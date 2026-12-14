import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { captureRecoveryFromUrl } from './auth/recoveryUrl';
import { authAvailable } from './auth/client';
import { useHashPath } from './app/router';
import { routeFor, routes } from './app/routes';
import { AppLayout } from './ui/layout/AppLayout';
import { Page } from './pages/pages';

// A37: read and strip any password-reset parameters from the address bar BEFORE anything renders or logs.
captureRecoveryFromUrl();

const AccountScreen = lazy(() => import('./pages/account/AccountScreens'));
const settings = routes.find((r) => r.id === 'settings')!;

function App() {
  const path = useHashPath();
  if (path.startsWith('/account/')) {
    return (
      <AppLayout active={settings}>
        <Suspense fallback={<p className="text-sm text-stone">Loading…</p>}>
          <AccountScreen path={path} />
        </Suspense>
      </AppLayout>
    );
  }
  const active = routeFor(path);
  return (
    <AppLayout active={active}>
      <Page id={active.id} />
    </AppLayout>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Account checks (recovery redirect, authorization recheck) load after the first render, only when configured.
if (authAvailable()) void import('./auth/boot').then((m) => m.startAccountChecks());
