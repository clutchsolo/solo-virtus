import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../src/data/ids';
import { PROTOCOL, UserTx, admin, apply, asUser, closeAll, envelope, errorOf, makeAccount, readyDevice, type Account, type ApplyResponse } from './helpers';
import type { ClientRow } from './fixtures';
import { T0, make, type base } from './rows';

// A25: transaction-watermark state feed. Proves that clients converge to the server state without missing a
// change, under late commits, long transactions, transactions without an xid, paging during writes, tombstones,
// interrupted sessions and forged cursors/tokens.

type FeedRow = { table: string; id: string; txid: string; revision: number; deleted: boolean; data: Record<string, unknown> };
type Page = { rows: FeedRow[]; watermark: string; next_page_token: string | null; ack_token?: string };
type Model = Map<string, { revision: number; deleted: boolean; data: Record<string, unknown> }>;

const later = (r: Record<string, unknown>, f: Record<string, unknown>) => ({ ...r, ...f, updated_at: '2030-01-05T08:00:00.000Z', revision: (r.revision as number) + 1 });
const pullPage = (who: Account, dev: string, since: string | null, token: string | null, limit: number) => asUser<Page>(who, 'sv_pull_changes', PROTOCOL, dev, since, token, limit);

/** One complete pull session (each page in its own transaction, like the Data API), applied to a client model. */
async function session(who: Account, dev: string, since: string, model: Model, limit = 7, between?: (page: number) => Promise<void>) {
  const seen: FeedRow[] = [];
  let page = await pullPage(who, dev, since, null, limit);
  for (let n = 0; ; n++) {
    for (const r of page.rows) {
      seen.push(r);
      const k = `${r.table}/${r.id}`;
      const cur = model.get(k);
      if (!cur || cur.revision <= r.revision) model.set(k, { revision: r.revision, deleted: r.deleted, data: r.data });
    }
    if (!page.next_page_token) break;
    await between?.(n);
    page = await pullPage(who, dev, null, page.next_page_token, limit);
  }
  const ack = await asUser<{ acked_cursor: string }>(who, 'sv_ack_pull', PROTOCOL, dev, page.ack_token);
  return { seen, watermark: page.watermark, cursor: ack.acked_cursor };
}
async function serverState(who: Account): Promise<Model> {
  const m: Model = new Map();
  for (const t of ['meal_logs', 'sessions', 'session_exercises', 'sets', 'checkins']) {
    const { rows } = await admin().query(`select id::text, revision, deleted, data from public.${t} where owner_id = $1`, [who.id]);
    for (const r of rows) m.set(`${t}/${r.id}`, { revision: Number(r.revision), deleted: r.deleted, data: r.data });
  }
  return m;
}
const same = (a: Model, b: Model) => {
  expect([...a.keys()].sort()).toEqual([...b.keys()].sort());
  for (const [k, v] of b) expect(a.get(k), k).toEqual(v);
};
async function insertMeals(who: Account, dev: string, n: number) {
  const meals = Array.from({ length: n }, (_, i) => make.meal(`meal ${i}`));
  await apply(who, dev, await Promise.all(meals.map((m) => envelope('meal_logs', 'insert', m, null))));
  return meals;
}

let A: Account;
beforeAll(async () => {
  A = await makeAccount('feed');
});
afterAll(closeAll);

describe('pull sessions and cursors', () => {
  it('pages through every change exactly once in (txid, table, id) order; the acked cursor then returns nothing old', async () => {
    const dev = await readyDevice(A);
    await insertMeals(A, dev, 23);
    const model: Model = new Map();
    const s1 = await session(A, dev, '0', model, 5);
    expect(s1.seen.length).toBe(new Set(s1.seen.map((r) => r.id)).size);
    const keys = s1.seen.map((r) => [BigInt(r.txid), r.table, r.id] as const);
    for (let i = 1; i < keys.length; i++) {
      const [a, b] = [keys[i - 1]!, keys[i]!];
      expect(a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])))).toBe(true);
    }
    same(model, await serverState(A));
    expect(s1.cursor).toBe(s1.watermark);
    const s2 = await session(A, dev, s1.cursor, model, 5);
    expect(s2.seen).toEqual([]);
  });

  it('rows written in one transaction share a txid and survive being split across pages', async () => {
    const B = await makeAccount('feed-batch');
    const dev = await readyDevice(B);
    await insertMeals(B, dev, 3);
    const model: Model = new Map();
    const s = await session(B, dev, '0', model, 1);
    expect(new Set(s.seen.map((r) => r.txid)).size).toBe(1);
    expect(s.seen.length).toBe(3);
    same(model, await serverState(B));
  });

  it('an interrupted session (no acknowledgement) is simply repeated', async () => {
    const B = await makeAccount('feed-interrupt');
    const dev = await readyDevice(B);
    await insertMeals(B, dev, 6);
    const first = await pullPage(B, dev, '0', null, 2); // ... the device goes offline here
    expect(first.next_page_token).not.toBeNull();
    const model: Model = new Map();
    const s = await session(B, dev, '0', model, 2);
    expect(s.seen.length).toBe(6);
    same(model, await serverState(B));
  });
});

describe('late commits and transaction ids', () => {
  it('a lower transaction id committing after a higher one is delivered by the next session, never skipped', async () => {
    const B = await makeAccount('feed-late');
    const dev = await readyDevice(B);
    const model: Model = new Map();
    const late = await UserTx.begin(B);
    await late.call<ApplyResponse>('sv_apply_changes', PROTOCOL, dev, [await envelope('meal_logs', 'insert', make.meal('late, lower xid'), null)]);
    await insertMeals(B, dev, 2); // higher xid, committed first
    const s1 = await session(B, dev, '0', model);
    expect(s1.seen.map((r) => r.data.name)).not.toContain('late, lower xid');
    expect(s1.seen.length).toBe(0); // W sits below the open transaction, so the newer commit waits too
    await late.commit();
    const s2 = await session(B, dev, s1.cursor, model);
    expect(s2.seen.map((r) => r.data.name).sort()).toEqual(['late, lower xid', 'meal 0', 'meal 1']);
    same(model, await serverState(B));
  });

  it('a transaction that had no transaction id when W was taken is delivered later', async () => {
    const B = await makeAccount('feed-noxid');
    const dev = await readyDevice(B);
    const model: Model = new Map();
    const reader = await UserTx.begin(B);
    await reader.call('sv_account_status', PROTOCOL); // reads only: no xid yet
    expect((await reader.client.query('select pg_current_xact_id_if_assigned() x')).rows[0].x).toBeNull();
    const s1 = await session(B, dev, '0', model);
    await reader.call<ApplyResponse>('sv_apply_changes', PROTOCOL, dev, [await envelope('meal_logs', 'insert', make.meal('written later'), null)]);
    await reader.commit();
    const s2 = await session(B, dev, s1.cursor, model);
    expect(s2.seen.map((r) => r.data.name)).toEqual(['written later']);
  });

  it('a long-running transaction holds the watermark back (delay, not loss)', async () => {
    const B = await makeAccount('feed-long');
    const dev = await readyDevice(B);
    const model: Model = new Map();
    const long = await UserTx.begin(B);
    await long.call<ApplyResponse>('sv_apply_changes', PROTOCOL, dev, [await envelope('checkins', 'insert', make.checkin(), null)]);
    for (let i = 0; i < 3; i++) await insertMeals(B, dev, 2);
    const held = await session(B, dev, '0', model);
    expect(held.seen.length).toBe(0);
    await long.commit();
    await session(B, dev, held.cursor, model);
    same(model, await serverState(B));
  });
});

describe('changes during a session', () => {
  it('rows and tombstones changed between pages, plus concurrent pushes, converge after the next session', async () => {
    const B = await makeAccount('feed-paging');
    const dev = await readyDevice(B);
    const meals = await insertMeals(B, dev, 12);
    const model: Model = new Map();
    const s1 = await session(B, dev, '0', model, 3, async (page) => {
      if (page !== 1) return;
      await apply(B, dev, [
        await envelope('meal_logs', 'update', later(meals[0]!, { name: 'edited (already sent)' }), 1),
        await envelope('meal_logs', 'update', later(meals[11]!, { name: 'edited (not yet sent)' }), 1),
        await envelope('meal_logs', 'delete', later(meals[10]!, { deleted_at: T0 }), 1),
      ]);
      await insertMeals(B, dev, 2);
    });
    expect(s1.seen.length).toBeLessThanOrEqual(14);
    await session(B, dev, s1.cursor, model, 3);
    same(model, await serverState(B));
    expect(model.get(`meal_logs/${meals[10]!.id}`)).toMatchObject({ deleted: true });
  });

  it('randomized interleavings of writes, open transactions and paged pulls always converge', async () => {
    const B = await makeAccount('feed-random');
    const dev = await readyDevice(B);
    const model: Model = new Map();
    let cursor = '0';
    let seed = 20261209;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    const rows: { row: ReturnType<typeof base>; rev: number; deleted: boolean }[] = [];
    for (let round = 0; round < 25; round++) {
      const open: UserTx[] = [];
      const busy = new Set<number>(); // rows locked by a still-open transaction in this round
      for (let k = 0; k < 1 + rand(4); k++) {
        const choice = rand(4);
        const free = rows.map((_, i) => i).filter((i) => !busy.has(i));
        let e;
        let index: number;
        if (choice === 0 || free.length === 0) {
          const row = make.meal(`r${round}-${k}`);
          rows.push({ row, rev: 1, deleted: false });
          index = rows.length - 1;
          e = await envelope('meal_logs', 'insert', row, null);
        } else {
          index = free[rand(free.length)]!;
          const t = rows[index]!;
          const op = t.deleted ? 'undelete' : choice === 1 ? 'delete' : 'update';
          const next = later(t.row, op === 'undelete' ? { deleted_at: null } : op === 'delete' ? { deleted_at: T0 } : { name: `n${round}-${k}` });
          e = await envelope('meal_logs', op, next, t.rev);
          t.row = next as ClientRow;
          t.rev += 1;
          t.deleted = op === 'delete';
        }
        if (rand(3) === 0) {
          busy.add(index);
          const tx = await UserTx.begin(B);
          await tx.call('sv_apply_changes', PROTOCOL, dev, [e]);
          open.push(tx);
        } else {
          const [r] = await apply(B, dev, [e]);
          expect(r!.status).toBe('applied');
        }
      }
      cursor = (await session(B, dev, cursor, model, 1 + rand(5))).cursor;
      for (const tx of open) await tx.commit();
    }
    await session(B, dev, cursor, model, 4);
    same(model, await serverState(B));
  });

  it('full reconciliation after a lost cursor: the manifest lists every row exactly once', async () => {
    const B = await makeAccount('feed-manifest');
    const dev = await readyDevice(B);
    await insertMeals(B, dev, 9);
    const ids: string[] = [];
    let after: string | null = null;
    do {
      const page: { rows: { id: string }[]; next_after: string | null } = await asUser(B, 'sv_list_manifest', PROTOCOL, 'meal_logs', after, 4);
      ids.push(...page.rows.map((r) => r.id));
      after = page.next_after;
    } while (after);
    const { rows } = await admin().query(`select id::text from public.meal_logs where owner_id = $1 order by id`, [B.id]);
    expect(ids).toEqual(rows.map((r) => r.id));
    const model: Model = new Map();
    await session(B, dev, '0', model); // pulling from 0 is always allowed
    same(model, await serverState(B));
  });
});

describe('protected cursors and tokens (A25)', () => {
  it('refuses future cursors, forged or foreign tokens, and acknowledgements that were not issued', async () => {
    const B = await makeAccount('feed-tokens');
    const dev = await readyDevice(B);
    const other = newId();
    await asUser(B, 'sv_register_device', PROTOCOL, other, 'other device');
    await insertMeals(B, dev, 4);
    expect(await errorOf(pullPage(B, dev, '999999999', null, 10))).toMatch(/sv:invalid_cursor/);
    expect(await errorOf(pullPage(B, dev, '-1', null, 10))).toMatch(/sv:invalid_cursor/);
    const p = await pullPage(B, dev, '0', null, 2);
    const token = p.next_page_token!;
    const [body, sig] = token.split('.') as [string, string];
    const tampered = Buffer.from(Buffer.from(body, 'hex').toString('utf8').replace(/"w": "\d+"/, '"w": "99999999"'), 'utf8').toString('hex');
    expect(await errorOf(pullPage(B, dev, null, `${tampered}.${sig}`, 2))).toMatch(/sv:invalid_token/);
    expect(await errorOf(pullPage(B, other, null, token, 2))).toMatch(/sv:invalid_token/);
    const C = await makeAccount('feed-thief');
    const cDev = await readyDevice(C);
    expect(await errorOf(pullPage(C, cDev, null, token, 2))).toMatch(/sv:invalid_token/);
    expect(await errorOf(asUser(B, 'sv_ack_pull', PROTOCOL, dev, token))).toMatch(/sv:invalid_token/); // a page token is not an ack
    // Only an issued acknowledgement moves the cursor, and never backwards.
    const s = await session(B, dev, '0', new Map());
    const before = BigInt(s.cursor);
    const oldAck = (await pullPage(B, other, '0', null, 1000)).ack_token!;
    expect(await errorOf(asUser(B, 'sv_ack_pull', PROTOCOL, dev, oldAck))).toMatch(/sv:invalid_token/); // issued to the other device
    expect(BigInt((await session(B, dev, s.cursor, new Map())).cursor)).toBeGreaterThanOrEqual(before);
  });
});
