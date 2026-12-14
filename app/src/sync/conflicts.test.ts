import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { MealLogRow, SessionRow, SetRow } from '../data/db';
import { ChoiceNotAllowedError, NeedsConfirmationError, StaleConflictPreviewError, previewConflict, resolveConflict } from './conflicts';
import { FakeSyncServer } from './testServer';
import { add, contents, device, get, rows, serverContents, type Device } from './testKit';

// C12, C43, C44 (A42): conflicts keep every version; resolution uses a fresh preview with expected local and server
// revisions; later local edits are never discarded silently; the three delete situations of §7.3. Synthetic data.

const U = 'user-a';
let fake: FakeSyncServer;
let a: Device;
let b: Device;
beforeEach(async () => {
  fake = new FakeSyncServer();
  a = await device(fake, U);
  b = await device(fake, U);
});
const ok = async (d: Device) => {
  const r = await d.engine.runCycle();
  expect(r.status, JSON.stringify(r)).toBe('ok');
  return r;
};
const latest = async <T extends { revision: number }>(d: Device, t: 'meal_logs' | 'sessions' | 'sets', id: string) => (await get(d, t, id)) as unknown as T;
const rename = async (d: Device, id: string, name: string) => d.repo.update('meal_logs', id, (await latest<MealLogRow>(d, 'meal_logs', id)).revision, { name }, 'test');

/** A edits offline while B's edit reaches the server first → one open conflict on A. */
async function editConflict() {
  const m = await add<MealLogRow>(a, 'meal_logs', rows.meal('Start'));
  await ok(a);
  await ok(b);
  await rename(b, m.id, 'From B');
  await ok(b);
  await rename(a, m.id, 'From A');
  await ok(a);
  const c = (await a.db.sync_conflicts.where('status').equals('open').toArray())[0]!;
  return { m, c };
}
const expectAll = async () => {
  await ok(a);
  await ok(b);
  await ok(a);
  expect(await contents(a)).toEqual(await contents(b));
  expect(await contents(a)).toEqual(serverContents(fake, U));
};

describe('C12 / C43 conflict resolution', () => {
  it('keeps the original envelope, the server version and the local record', async () => {
    const { c } = await editConflict();
    expect(c.envelope!.payload).toMatchObject({ name: 'From A' });
    expect(c.server!.data).toMatchObject({ name: 'From B' });
    expect(c.local_at_conflict).toMatchObject({ name: 'From A' });
    expect(c.reason).toBe('stale');
  });

  it('identical content is closed automatically and nothing is sent', async () => {
    const m = await add<MealLogRow>(a, 'meal_logs', rows.meal('Start'));
    await ok(a);
    await ok(b);
    // Both devices write exactly the same content (same timestamp): not a real disagreement.
    const now = () => new Date('2030-02-01T00:00:00.000Z');
    const same = async (d: Device) => {
      const r = await latest<MealLogRow>(d, 'meal_logs', m.id);
      await d.db.transaction('rw', d.db.tables, async () => {
        await d.repo.internal.patch('meal_logs', m.id, r.revision, { name: 'Same' }, 't');
        await d.repo.internal.bump();
      });
    };
    a.repo.internal.now = () => now().toISOString();
    b.repo.internal.now = () => now().toISOString();
    await same(a);
    await same(b);
    await ok(b);
    await ok(a);
    const all = await a.db.sync_conflicts.toArray();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ status: 'resolved', resolution: 'identical' });
    expect(await a.db.outbox.count()).toBe(0);
    await expectAll();
  });

  it('keep the server version: applied with history; later local edits need confirmation', async () => {
    const { m, c } = await editConflict();
    await rename(a, m.id, 'Later on A'); // a later local edit
    const p = await previewConflict(a.engine, c.id);
    expect(p.laterLocalEdits).toBe(true);
    await expect(resolveConflict(a.engine, c.id, 'keep_server', p)).rejects.toBeInstanceOf(NeedsConfirmationError);
    expect((await latest<MealLogRow>(a, 'meal_logs', m.id)).name).toBe('Later on A'); // nothing changed
    await resolveConflict(a.engine, c.id, 'keep_server', p, { confirmReplaceLaterEdits: true });
    expect((await latest<MealLogRow>(a, 'meal_logs', m.id)).name).toBe('From B');
    const hist = (await a.db.record_revisions.where('[table+row_id]').equals(['meal_logs', m.id]).toArray()).map((h) => (h.row as MealLogRow).name);
    expect(hist).toEqual(expect.arrayContaining(['From A', 'Later on A'])); // never lost
    await expectAll();
    expect(fake.row(U, 'meal_logs', m.id)!.data.name).toBe('From B');
  });

  it('keep mine: the CURRENT local record (later edits included) is sent against the previewed server revision', async () => {
    const { m, c } = await editConflict();
    await rename(a, m.id, 'Later on A');
    const p = await previewConflict(a.engine, c.id);
    await resolveConflict(a.engine, c.id, 'keep_mine', p);
    await expectAll();
    expect(fake.row(U, 'meal_logs', m.id)!.data.name).toBe('Later on A');
  });

  it('a stale preview (local changed) is refused and must be renewed', async () => {
    const { m, c } = await editConflict();
    const p = await previewConflict(a.engine, c.id);
    await rename(a, m.id, 'Changed after the preview');
    await expect(resolveConflict(a.engine, c.id, 'keep_mine', p)).rejects.toBeInstanceOf(StaleConflictPreviewError);
    const p2 = await previewConflict(a.engine, c.id);
    await resolveConflict(a.engine, c.id, 'keep_mine', p2);
    await expectAll();
    expect(fake.row(U, 'meal_logs', m.id)!.data.name).toBe('Changed after the preview');
  });

  it('a stale preview (server changed) is refused; the newer server version is shown instead', async () => {
    const { m, c } = await editConflict();
    const p = await previewConflict(a.engine, c.id);
    await rename(b, m.id, 'B again');
    await ok(b);
    await ok(a); // pulls the newer version (deferred: the record has an open conflict)
    await expect(resolveConflict(a.engine, c.id, 'keep_server', p)).rejects.toBeInstanceOf(StaleConflictPreviewError);
    const p2 = await previewConflict(a.engine, c.id);
    expect(p2.server!.data).toMatchObject({ name: 'B again' });
    expect(p2.serverRevision).toBeGreaterThan(p.serverRevision!);
    await resolveConflict(a.engine, c.id, 'keep_server', p2);
    await expectAll();
    expect((await latest<MealLogRow>(a, 'meal_logs', m.id)).name).toBe('B again');
  });

  it('keep mine against a server that moved on after resolving becomes a new conflict, never a force', async () => {
    const { m, c } = await editConflict();
    const p = await previewConflict(a.engine, c.id);
    await resolveConflict(a.engine, c.id, 'keep_mine', p);
    await rename(b, m.id, 'B moved on'); // before A pushes
    await ok(b);
    await ok(a);
    expect(fake.row(U, 'meal_logs', m.id)!.data.name).toBe('B moved on');
    expect(await a.db.sync_conflicts.where('status').equals('open').count()).toBe(1);
  });

  it('edit: the edited record is sent as "keep mine"', async () => {
    const { m, c } = await editConflict();
    const p = await previewConflict(a.engine, c.id);
    await resolveConflict(a.engine, c.id, 'edit', p, { changes: { name: 'Merged by hand' } });
    await expectAll();
    expect(fake.row(U, 'meal_logs', m.id)!.data.name).toBe('Merged by hand');
  });
});

describe('C44 the three delete situations (§7.3)', () => {
  it('an ordinary remote tombstone is applied with history (no conflict)', async () => {
    const m = await add<MealLogRow>(a, 'meal_logs', rows.meal());
    await ok(a);
    await ok(b);
    await b.repo.remove('meal_logs', m.id, (await latest<MealLogRow>(b, 'meal_logs', m.id)).revision, 't');
    await ok(b);
    await ok(a);
    expect((await latest<MealLogRow>(a, 'meal_logs', m.id)).deleted_at).not.toBeNull();
    expect(await a.db.sync_conflicts.count()).toBe(0);
  });

  it('edit vs delete: a conflict with both versions; restore or accept delete', async () => {
    const m = await add<MealLogRow>(a, 'meal_logs', rows.meal());
    await ok(a);
    await ok(b);
    await b.repo.remove('meal_logs', m.id, (await latest<MealLogRow>(b, 'meal_logs', m.id)).revision, 't');
    await ok(b);
    await rename(a, m.id, 'Edited on A');
    await ok(a);
    const c = (await a.db.sync_conflicts.toArray())[0]!;
    expect(c.reason).toBe('deleted');
    const p = await previewConflict(a.engine, c.id);
    expect(p.choices).toEqual(expect.arrayContaining(['restore', 'accept_delete']));
    await resolveConflict(a.engine, c.id, 'restore', p);
    await expectAll();
    expect(fake.row(U, 'meal_logs', m.id)).toMatchObject({ deleted: false });
    expect(fake.row(U, 'meal_logs', m.id)!.data.name).toBe('Edited on A');
  });

  it('local delete vs remote edit: a conflict; accepting the server version keeps the record', async () => {
    const m = await add<MealLogRow>(a, 'meal_logs', rows.meal());
    await ok(a);
    await ok(b);
    await rename(b, m.id, 'Edited on B');
    await ok(b);
    await a.repo.remove('meal_logs', m.id, 1, 't');
    await ok(a);
    const c = (await a.db.sync_conflicts.toArray())[0]!;
    const p = await previewConflict(a.engine, c.id);
    await resolveConflict(a.engine, c.id, 'keep_server', p);
    await expectAll();
    expect((await latest<MealLogRow>(a, 'meal_logs', m.id)).deleted_at).toBeNull();
  });

  it('local delete vs remote edit, keep mine: the delete wins after the server copy is made equal', async () => {
    const m = await add<MealLogRow>(a, 'meal_logs', rows.meal());
    await ok(a);
    await ok(b);
    await rename(b, m.id, 'Edited on B');
    await ok(b);
    await a.repo.remove('meal_logs', m.id, 1, 't');
    await ok(a);
    const c = (await a.db.sync_conflicts.toArray())[0]!;
    await resolveConflict(a.engine, c.id, 'keep_mine', await previewConflict(a.engine, c.id));
    await expectAll();
    expect(fake.row(U, 'meal_logs', m.id)).toMatchObject({ deleted: true });
  });

  it('a protected training record deleted elsewhere in a DIFFERENT version is held, not applied', async () => {
    const s = await add<SessionRow>(a, 'sessions', rows.session());
    const se = await add(a, 'session_exercises', rows.sessionExercise(s.id));
    const st = await add<SetRow>(a, 'sets', rows.set(se.id));
    await ok(a);
    await ok(b);
    // A changes the set and syncs; B (not yet pulled) deletes its older copy of the set.
    await a.repo.update('sets', st.id, (await latest<SetRow>(a, 'sets', st.id)).revision, { done: true }, 't');
    await ok(a);
    // B's delete is sent against B's base: a conflict on B (stale); and if B had pulled first, an ordinary delete
    // of the SAME version. Simulate the delete arriving from a device that deleted an older version:
    const server = fake.row(U, 'sets', st.id)!;
    fake.external(U, 'sets', { ...server.data, done: false, deleted_at: '2030-03-01T00:00:00.000Z' }, true);
    await ok(a);
    expect((await latest<SetRow>(a, 'sets', st.id)).deleted_at).toBeNull(); // held
    const c = (await a.db.sync_conflicts.toArray())[0]!;
    expect(c.reason).toBe('protected_delete');
    const p = await previewConflict(a.engine, c.id);
    await resolveConflict(a.engine, c.id, 'restore', p);
    await expectAll();
    expect(fake.row(U, 'sets', st.id)!.deleted).toBe(false);
  });

  it('a protected record deleted elsewhere in the SAME version is an ordinary delete', async () => {
    const s = await add<SessionRow>(a, 'sessions', rows.session());
    await ok(a);
    await ok(b);
    await b.repo.remove('sessions', s.id, (await latest<SessionRow>(b, 'sessions', s.id)).revision, 't');
    await ok(b);
    await ok(a);
    expect((await latest<SessionRow>(a, 'sessions', s.id)).deleted_at).not.toBeNull();
    expect(await a.db.sync_conflicts.count()).toBe(0);
  });

  it('accept delete is refused while live local children exist', async () => {
    const s = await add<SessionRow>(a, 'sessions', rows.session());
    await ok(a);
    await ok(b);
    await a.repo.update('sessions', s.id, 1, { notes: 'kept' } as never, 't');
    await add(a, 'session_exercises', rows.sessionExercise(s.id));
    await b.repo.remove('sessions', s.id, (await latest<SessionRow>(b, 'sessions', s.id)).revision, 't');
    await ok(b);
    await ok(a);
    const c = (await a.db.sync_conflicts.where('table').equals('sessions').toArray?.()) ?? (await a.db.sync_conflicts.toArray()).filter((x) => x.table === 'sessions');
    const conflict = c[0]!;
    const p = await previewConflict(a.engine, conflict.id);
    expect(p.liveChildren.length).toBe(1);
    expect(p.choices).not.toContain('accept_delete');
    await expect(resolveConflict(a.engine, conflict.id, 'accept_delete', p)).rejects.toBeInstanceOf(ChoiceNotAllowedError);
  });
});
