import { useEffect, useId, useState } from 'react';
import { closedMessage } from '../../auth/access';
import { browserDeps } from '../../auth/deps';
import { bindToAccount, checkAuthorization, signOut } from '../../auth/service';
import { href } from '../../app/router';
import type { ProfileEntry } from '../../data/profiles';
import { Card, Eyebrow } from '../../ui/primitives';
import { closeProfile, recordCounts, ui } from '../settings/dataAccess';
import { useAccount } from './useAccount';

// Settings → Account (M3B_PLAN §3; A15, A35–A37). Sync itself is not part of M3b: nothing is uploaded.

export const UNSYNCED = 'Records on this device haven’t been uploaded. They stay here and are not deleted.';
const NOT_ENCRYPTION = 'The lock is an access lock in this browser, not encryption: anyone with full access to this browser or device can still read the data.';

function when(iso: string | undefined) {
  if (!iso) return 'never';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'unknown' : d.toLocaleString();
}

/** The server sign-out result of a lock (A35: local and server sign-out are reported separately). */
export function serverSignOutText(entry: ProfileEntry): string | null {
  const s = entry.lock?.serverSignOut;
  if (s === 'confirmed') return 'Signed out on the server.';
  if (s === 'not_confirmed')
    return 'The server couldn’t be reached, so your session there hasn’t been ended. Its sign-in data has been removed from this device. To end it everywhere, use “Sign out everywhere” when you’re online.';
  return null;
}

/** Shown instead of the data tools while the profile is closed. Its records are untouched. */
export function LockedProfile({ entry, reason, online }: { entry: ProfileEntry; reason: Parameters<typeof closedMessage>[0]; online: boolean }) {
  const server = serverSignOutText(entry);
  return (
    <Card>
      <div className="space-y-3" role="status" data-testid="locked-profile">
        <Eyebrow>Profile locked</Eyebrow>
        <h2 className={ui.h2}>{entry.label}</h2>
        <p className="text-sm text-marble">{closedMessage(reason, entry)}</p>
        {entry.lock && <p className="text-sm text-marble">Locked on this device.{server ? ` ${server}` : ''}</p>}
        <p className="text-sm text-stone">{UNSYNCED}</p>
        <p className="text-sm text-stone">{NOT_ENCRYPTION}</p>
        {reason.reason === 'recovery_pending' ? (
          <a className={`${ui.primary} inline-flex items-center`} href={href('/account/recover')}>
            Continue the password reset
          </a>
        ) : online ? (
          <a className={`${ui.primary} inline-flex items-center`} href={href('/account/sign-in')}>
            Sign in
          </a>
        ) : (
          <p className="text-sm text-stone">Sign-in needs a connection.</p>
        )}
      </div>
    </Card>
  );
}

type Busy = null | 'local' | 'global' | 'check' | 'bind';

export default function AccountSettings() {
  const a = useAccount();
  const ids = { typed: useId() };
  const [busy, setBusy] = useState<Busy>(null);
  const [confirm, setConfirm] = useState<null | 'local' | 'global' | 'bind'>(null);
  const [typed, setTyped] = useState('');
  const [count, setCount] = useState<number | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (confirm !== 'bind') return;
    let live = true;
    // Opening the profile (and creating it on a fresh device) happens only on this deliberate action.
    recordCounts()
      .then(async (c) => {
        if (!live) return;
        setCount(c.total);
        await a.refresh();
      })
      .catch(() => live && setCount(null));
    return () => {
      live = false;
    };
  }, [confirm]); // eslint-disable-line react-hooks/exhaustive-deps -- refresh is stable

  if (!a.configured) {
    return (
      <Card>
        <Eyebrow>Account</Eyebrow>
        <h2 className={ui.h2}>Account and sync</h2>
        <p className={ui.note}>Sign-in isn’t set up in this version of the app. Your data stays on this device.</p>
      </Card>
    );
  }
  if (a.loading) return <p className="text-sm text-stone">Checking your account…</p>;

  const entry = a.entry;
  const boundHere = !!entry && entry.bindingState === 'bound';
  const auth = entry?.authorization;

  async function run(kind: Busy, fn: () => Promise<{ ok: boolean; message?: string }>) {
    setBusy(kind);
    setMessage(null);
    try {
      const r = await fn();
      setMessage(r.message ? { ok: r.ok, text: r.message } : null);
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
      setConfirm(null);
      setTyped('');
      await a.refresh();
    }
  }

  const doSignOut = (scope: 'local' | 'global') =>
    run(scope, async () => {
      const r = await signOut(browserDeps(), scope, closeProfile);
      if (!r.ok) return r;
      const server = r.server === 'confirmed' ? 'Signed out on the server.' : 'The server couldn’t be reached, so your session there hasn’t been ended. Its sign-in data has been removed from this device.';
      return { ok: true, message: `${r.locked ? 'Locked on this device. ' : 'Signed out on this device. '}${server}` };
    });

  return (
    <Card>
      <div className="space-y-4" data-testid="account-settings">
        <div>
          <Eyebrow>Account</Eyebrow>
          <h2 className={ui.h2}>Account and sync</h2>
        </div>

        {a.session ? (
          <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
            <dt className="text-stone">Signed in as</dt>
            <dd className="break-all text-marble" data-testid="account-email">{a.session.email ?? 'an account'}</dd>
            <dt className="text-stone">Access</dt>
            <dd className="text-marble">
              {boundHere && entry.boundUserId === a.session.userId && auth
                ? `${auth.status === 'authorized' ? 'Allowed' : 'Not allowed'} · last checked ${when(auth.checkedAt)}`
                : 'Checked when you sign in or link a profile'}
            </dd>
            <dt className="text-stone">Linked profile</dt>
            <dd className="text-marble">{boundHere ? `${entry.label} (${entry.boundEmail ?? 'this account'})` : 'None'}</dd>
            <dt className="text-stone">Sync</dt>
            <dd className="text-marble">Not started — comes in a later update. Nothing is uploaded.</dd>
          </dl>
        ) : (
          <div className="space-y-2">
            <p className="text-sm text-marble">Not signed in. Profiles that aren’t linked keep working on this device as before.</p>
            {boundHere && <p className="text-sm text-stone">This device’s profile is linked to {entry.boundEmail ?? 'an account'}.</p>}
            {a.online ? (
              <a className={`${ui.primary} inline-flex items-center`} href={href('/account/sign-in')}>
                Sign in
              </a>
            ) : (
              <p className="text-sm text-stone">Sign-in needs a connection.</p>
            )}
          </div>
        )}

        {message && (
          <p role={message.ok ? 'status' : 'alert'} className={message.ok ? ui.status : ui.alert} data-testid="account-message">
            {message.text}
          </p>
        )}

        {a.session && (!entry || entry.bindingState === 'unbound') && a.access?.open && (
          <div className={ui.box}>
            <h3 className="text-sm font-semibold text-marble">Link this profile to {a.session.email ?? 'this account'}</h3>
            {confirm !== 'bind' ? (
              <button type="button" className={ui.secondary} disabled={!a.online || busy !== null} onClick={() => setConfirm('bind')}>
                Link this profile…
              </button>
            ) : !entry ? (
              <p className="text-sm text-stone">Preparing this profile…</p>
            ) : (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void run('bind', () => bindToAccount(browserDeps(), entry.profileId, typed));
                }}
              >
                <ul className="list-disc space-y-1 pl-5 text-sm text-marble">
                  <li>Profile: {entry.label}</li>
                  <li>Records on this device: {count ?? '…'}</li>
                  <li>Nothing is uploaded now. Uploading is a separate step in a later update.</li>
                  <li>The link can’t be moved to another account later.</li>
                  <li>{NOT_ENCRYPTION}</li>
                </ul>
                <label className={ui.label} htmlFor={ids.typed}>
                  Type the profile name to confirm: <span className="font-semibold">{entry.label}</span>
                </label>
                <input id={ids.typed} className={`${ui.file} font-normal`} value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} />
                <div className="flex flex-wrap gap-3">
                  <button type="submit" className={ui.primary} disabled={typed !== entry.label || !a.online || busy !== null}>
                    {busy === 'bind' ? 'Linking…' : 'Link profile'}
                  </button>
                  <button type="button" className={ui.secondary} onClick={() => (setConfirm(null), setTyped(''))}>
                    Cancel
                  </button>
                </div>
              </form>
            )}
            {!a.online && <p className="text-sm text-stone">Linking needs a connection.</p>}
          </div>
        )}

        {a.session && (
          <div className="space-y-3">
            {boundHere && a.online && (
              <button type="button" className={ui.secondary} disabled={busy !== null} onClick={() => void run('check', async () => {
                const r = await checkAuthorization(browserDeps());
                const text = { authorized: 'Your account is allowed.', not_authorized: 'This account is no longer allowed. The profile is locked; its data stays here.', revoked: 'Your session was ended. The profile is locked; its data stays here.', update_required: 'This version needs an update. Reload the page.', temporary: 'Couldn’t check your account right now; nothing changed.', skipped: 'Nothing to check.' }[r];
                return { ok: r === 'authorized' || r === 'skipped' || r === 'temporary', message: text };
              })}>
                {busy === 'check' ? 'Checking…' : 'Check access now'}
              </button>
            )}

            {confirm === 'local' || confirm === 'global' ? (
              <div className={ui.box} role="group" aria-label={confirm === 'local' ? 'Confirm sign out' : 'Confirm sign out everywhere'}>
                <p className="text-sm text-marble">{UNSYNCED}</p>
                {boundHere && <p className="text-sm text-marble">{entry.label} will be locked on this device until you sign in again.</p>}
                {confirm === 'global' && (
                  <ul className="list-disc space-y-1 pl-5 text-sm text-stone">
                    <li>Other devices stop at their next refresh.</li>
                    <li>A device that’s offline keeps offline access until it reconnects.</li>
                    <li>Access already issued stays valid for up to an hour.</li>
                  </ul>
                )}
                <div className="flex flex-wrap gap-3">
                  <button type="button" className={ui.primary} disabled={busy !== null || (confirm === 'global' && !a.online)} onClick={() => void doSignOut(confirm)}>
                    {busy ? 'Signing out…' : confirm === 'local' ? 'Sign out' : 'Sign out everywhere'}
                  </button>
                  <button type="button" className={ui.secondary} onClick={() => setConfirm(null)}>
                    Cancel
                  </button>
                </div>
                {confirm === 'global' && !a.online && <p className="text-sm text-stone">Signing out everywhere needs a connection. Nothing was changed.</p>}
              </div>
            ) : (
              <div className="flex flex-wrap gap-3">
                <button type="button" className={ui.secondary} disabled={busy !== null} onClick={() => setConfirm('local')}>
                  Sign out
                </button>
                <button type="button" className={ui.secondary} disabled={busy !== null} onClick={() => setConfirm('global')}>
                  Sign out everywhere…
                </button>
              </div>
            )}
            <div>
              <button type="button" className={ui.secondary} disabled aria-describedby="erase-reason">
                Sign out and erase this device
              </button>
              <p id="erase-reason" className="mt-1 text-sm text-stone">
                Not available: no record on this device has been uploaded yet, so erasing would lose them.
              </p>
            </div>
          </div>
        )}

        <details className="rounded-lg border border-line p-3 text-sm">
          <summary className="min-h-11 cursor-pointer content-center font-medium text-marble">About this lock</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-stone">
            <li>A linked profile opens only for its account, on a device where that account signed in and was allowed.</li>
            <li>A device that stays offline can’t learn that access was withdrawn; it keeps offline access until it reconnects.</li>
            <li>Access already issued stays valid on the server for up to an hour, but the server checks the allow-list on every request.</li>
            <li>{NOT_ENCRYPTION}</li>
          </ul>
        </details>
      </div>
    </Card>
  );
}
