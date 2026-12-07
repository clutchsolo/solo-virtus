import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { useHashPath } from './app/router';
import { routeFor } from './app/routes';
import { AppLayout } from './ui/layout/AppLayout';
import { Page } from './pages/pages';

function App() {
  const active = routeFor(useHashPath());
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
