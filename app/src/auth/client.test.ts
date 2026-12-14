import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { watchSessionLoss } from './client';

// F22: a session the SDK removes by itself (SIGNED_OUT after a definitive refresh/user rejection) is reported with
// the identity of the session last seen. Synthetic identities only.

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '');
const token = (sub: string, sid: string) => `${b64({ alg: 'none' })}.${b64({ sub, session_id: sid })}.sig`;
const A = '11111111-1111-4111-8111-111111111111';

function fakeClient() {
  let cb: ((event: string, session: unknown) => void) | null = null;
  const client = { auth: { onAuthStateChange: (f: typeof cb) => ((cb = f), { data: { subscription: { unsubscribe: () => undefined } } }) } };
  return { client: client as unknown as SupabaseClient, emit: (event: string, session: unknown) => cb!(event, session) };
}

const later = () => new Promise((r) => setTimeout(r, 5));

describe('watchSessionLoss (F22)', () => {
  it('reports the last seen session when the SDK signs out by itself, once', async () => {
    const f = fakeClient();
    const lost: unknown[] = [];
    watchSessionLoss(f.client, (s) => lost.push(s));
    f.emit('INITIAL_SESSION', { access_token: token(A, 's1'), user: { email: 'synthetic-a@example.invalid' } });
    f.emit('TOKEN_REFRESHED', { access_token: token(A, 's1'), user: { email: 'synthetic-a@example.invalid' } });
    f.emit('SIGNED_OUT', null);
    f.emit('SIGNED_OUT', null);
    await later();
    expect(lost).toEqual([{ userId: A, sessionId: 's1', email: 'synthetic-a@example.invalid' }]);
  });

  it('reports nothing when no session was seen, or for other events without a session', async () => {
    const f = fakeClient();
    const lost: unknown[] = [];
    watchSessionLoss(f.client, (s) => lost.push(s));
    f.emit('INITIAL_SESSION', null);
    f.emit('SIGNED_OUT', null);
    await later();
    expect(lost).toEqual([]);
  });
});
