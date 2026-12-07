import { useEffect, useRef, type ReactNode } from 'react';
import type { RouteDef } from '../../app/routes';
import { BottomNav, MobileHeader, Sidebar } from './Navigation';

export function AppLayout({ active, children }: { active: RouteDef; children: ReactNode }) {
  const first = useRef(true);

  // On navigation (not on first load): reset scroll and move focus to the new page title for screen readers.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    window.scrollTo(0, 0);
    document.getElementById('page-title')?.focus();
    document.title = `${active.label} · SOLO Virtus`;
  }, [active.id, active.label]);

  return (
    <>
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('page-title')?.focus();
        }}
        className="sr-only z-50 rounded-lg bg-bronze px-4 py-3 font-semibold text-obsidian focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <MobileHeader active={active} />
      <Sidebar active={active} />
      <main
        id="main"
        className="mx-auto max-w-3xl px-4 pt-6 pb-[calc(var(--nav-h)+env(safe-area-inset-bottom)+1.5rem)] lg:ml-60 lg:max-w-4xl lg:px-10 lg:pt-10 lg:pb-12"
      >
        {children}
      </main>
      <BottomNav active={active} />
    </>
  );
}
