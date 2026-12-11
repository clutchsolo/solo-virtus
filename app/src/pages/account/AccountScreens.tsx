import { useEffect, useId, useRef, useState } from 'react';
import { browserDeps } from '../../auth/deps';
import { cancelRecovery, requestRecovery, resumeRecovery, setNewPassword, signIn, type RecoveryState } from '../../auth/service';
import { href } from '../../app/router';
import { Card, Eyebrow, PageTitle } from '../../ui/primitives';
import { ui } from '../settings/dataAccess';
import { useOnline } from './useAccount';

// Account screens (M3B_PLAN §3): #/account/sign-in and #/account/recover. No registration (sign-up is disabled).
// Passwords, codes and tokens are never logged, stored by us or shown (B24).

const field = 'mt-2 block min-h-11 w-full rounded-lg border border-line bg-obsidian px-3 py-2 text-base text-marble';

function Notice({ ok, text }: { ok: boolean; text: string }) {
  return (
    <p role={ok ? 'status' : 'alert'} className={ok ? ui.status : ui.alert} data-testid="account-message">
      {text}
    </p>
  );
}

function SignIn() {
  const ids = { email: useId(), password: useId() };
  const online = useOnline();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <Eyebrow>Account</Eyebrow>
        <PageTitle>Sign in</PageTitle>
        <p className="text-stone">For accounts set up by the owner. Signing in uploads nothing.</p>
      </header>
      <Card>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setMsg(null);
            void signIn(browserDeps(), email, password)
              .then((r) => {
                setPassword('');
                if (r.ok && r.checked !== false) {
                  window.location.hash = '#/settings';
                  return;
                }
                setMsg({ ok: r.ok, text: r.message ?? '' });
              })
              .finally(() => setBusy(false));
          }}
        >
          <div>
            <label className={ui.label} htmlFor={ids.email}>
              Email
            </label>
            <input id={ids.email} className={field} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div>
            <label className={ui.label} htmlFor={ids.password}>
              Password
            </label>
            <input id={ids.password} className={field} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {msg && <Notice {...msg} />}
          {!online && <p className="text-sm text-stone">Signing in needs a connection.</p>}
          <div className="flex flex-wrap items-center gap-4">
            <button type="submit" className={ui.primary} disabled={busy || !online}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
            <a className="inline-flex min-h-11 items-center text-sm text-bronze underline underline-offset-4" href={href('/account/recover')}>
              Forgot password?
            </a>
          </div>
        </form>
      </Card>
      <a className="inline-flex min-h-11 items-center text-sm text-stone underline underline-offset-4" href={href('/settings')}>
        Back to Settings
      </a>
    </div>
  );
}

function RequestLink({ intro }: { intro?: string }) {
  const id = useId();
  const online = useOnline();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setMsg(null);
        void requestRecovery(browserDeps(), email)
          .then((r) => setMsg({ ok: r.ok, text: r.message ?? '' }))
          .finally(() => setBusy(false));
      }}
    >
      {intro && <p className="text-sm text-marble">{intro}</p>}
      <div>
        <label className={ui.label} htmlFor={id}>
          Email
        </label>
        <input id={id} className={field} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <p className="text-sm text-stone">Open the email’s link in this same browser. At most two reset emails can be sent per hour.</p>
      {msg && <Notice {...msg} />}
      <button type="submit" className={ui.primary} disabled={busy || !online}>
        {busy ? 'Sending…' : 'Send reset email'}
      </button>
      {!online && <p className="text-sm text-stone">This needs a connection.</p>}
    </form>
  );
}

function SetPassword({ onDone }: { onDone: (text: string) => void }) {
  const ids = { pw: useId(), again: useId() };
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (pw !== again) return setMsg('The two passwords don’t match.');
        setBusy(true);
        setMsg(null);
        void setNewPassword(browserDeps(), pw)
          .then((r) => (r.ok ? onDone(r.message ?? '') : setMsg(r.message)))
          .finally(() => {
            setBusy(false);
            setPw('');
            setAgain('');
          });
      }}
    >
      <p className="text-sm text-marble">No profile opens until you’ve set a new password and signed in with it.</p>
      <div>
        <label className={ui.label} htmlFor={ids.pw}>
          New password (at least 12 characters)
        </label>
        <input id={ids.pw} className={field} type="password" autoComplete="new-password" minLength={12} required value={pw} onChange={(e) => setPw(e.target.value)} />
      </div>
      <div>
        <label className={ui.label} htmlFor={ids.again}>
          New password again
        </label>
        <input id={ids.again} className={field} type="password" autoComplete="new-password" minLength={12} required value={again} onChange={(e) => setAgain(e.target.value)} />
      </div>
      {msg && <Notice ok={false} text={msg} />}
      <div className="flex flex-wrap gap-3">
        <button type="submit" className={ui.primary} disabled={busy}>
          {busy ? 'Saving…' : 'Set new password'}
        </button>
        <button
          type="button"
          className={ui.secondary}
          disabled={busy}
          onClick={() => void cancelRecovery(browserDeps()).then(() => onDone('Password reset cancelled. Nothing was changed; linked profiles stay locked until you sign in.'))}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function Recover() {
  const [state, setState] = useState<RecoveryState | { state: 'loading' } | { state: 'done'; message: string }>({ state: 'loading' });
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return; // StrictMode runs effects twice; the captured link is handed over once
    started.current = true;
    void resumeRecovery(browserDeps())
      .then(setState)
      .catch(() => setState({ state: 'failed', message: 'The reset couldn’t be continued. Request a new link below.' }));
  }, []);
  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <Eyebrow>Account</Eyebrow>
        <PageTitle>{state.state === 'set_password' ? 'Set a new password' : 'Reset your password'}</PageTitle>
      </header>
      <Card>
        {state.state === 'loading' && <p className="text-sm text-stone">Checking…</p>}
        {state.state === 'none' && <RequestLink />}
        {state.state === 'failed' && (
          <div className="space-y-4">
            <Notice ok={false} text={state.message} />
            <RequestLink />
          </div>
        )}
        {state.state === 'set_password' && <SetPassword onDone={(message) => setState({ state: 'done', message })} />}
        {state.state === 'done' && (
          <div className="space-y-4">
            <Notice ok text={state.message} />
            <a className={`${ui.primary} inline-flex items-center`} href={href('/account/sign-in')}>
              Sign in
            </a>
          </div>
        )}
      </Card>
      {state.state !== 'set_password' && (
        <a className="inline-flex min-h-11 items-center text-sm text-stone underline underline-offset-4" href={href('/settings')}>
          Back to Settings
        </a>
      )}
    </div>
  );
}

export default function AccountScreen({ path }: { path: string }) {
  return path === '/account/recover' ? <Recover /> : <SignIn />;
}
