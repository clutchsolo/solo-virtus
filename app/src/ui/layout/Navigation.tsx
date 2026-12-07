import { useEffect, useId, useRef, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { href } from '../../app/router';
import { menuRoutes, routes, tabRoutes, type RouteDef } from '../../app/routes';

const linkState = (active: boolean) =>
  active ? 'text-bronze' : 'text-stone hover:text-marble';

export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <a href={href('/')} className="inline-flex min-h-11 min-w-0 max-w-full flex-col justify-center rounded-md">
      <span className={`font-brand font-medium tracking-[0.18em] text-marble ${compact ? 'text-lg' : 'text-xl'}`}>
        SOLO VIRTUS
      </span>
      <span className="text-[0.625rem] font-medium tracking-[0.28em] text-bronze">PERSONAL PERFORMANCE</span>
      <span className="sr-only">(Today)</span>
    </a>
  );
}

/** Mobile header (below 1024 px): wordmark + "More" disclosure menu with Coach, Schedule, Settings (D2). */
export function MobileHeader({ active }: { active: RouteDef }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // While open: focus the first item; Escape closes and returns focus to the button;
  // a tap/click or keyboard focus outside the menu closes it.
  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLAnchorElement>('a')?.focus();
    const outside = (t: EventTarget | null) =>
      t instanceof Node && !panelRef.current?.contains(t) && !buttonRef.current?.contains(t);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onPointer = (e: PointerEvent) => outside(e.target) && setOpen(false);
    const onFocus = (e: FocusEvent) => outside(e.target) && setOpen(false);
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('focusin', onFocus);
    };
  }, [open]);

  const menuActive = active.placement === 'menu';

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-obsidian/95 pt-[env(safe-area-inset-top)] backdrop-blur lg:hidden">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-1">
        <Wordmark compact />
        <div className="relative">
          <button
            ref={buttonRef}
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((o) => !o)}
            className={`inline-flex min-h-11 min-w-11 items-center gap-2 rounded-lg border border-line px-3 text-sm font-medium transition-colors ${
              menuActive ? 'text-bronze' : 'text-marble'
            }`}
          >
            {open ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
            <span>More</span>
          </button>
          <div
            ref={panelRef}
            id={panelId}
            hidden={!open}
            className="absolute right-0 mt-2 w-56 rounded-xl border border-line bg-graphite p-1 shadow-xl shadow-black/40"
          >
            <nav aria-label="More pages">
              <ul>
                {menuRoutes.map((r) => (
                  <li key={r.id}>
                    <a
                      href={href(r.path)}
                      onClick={() => setOpen(false)}
                      aria-current={r.id === active.id ? 'page' : undefined}
                      className={`flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors ${linkState(
                        r.id === active.id,
                      )}`}
                    >
                      <r.icon size={20} aria-hidden="true" />
                      {r.label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          </div>
        </div>
      </div>
    </header>
  );
}

/** Mobile bottom tabs (below 1024 px): Today, Train, Fuel, Recover, Progress. */
export function BottomNav({ active }: { active: RouteDef }) {
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-obsidian/95 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur lg:hidden"
    >
      <ul className="mx-auto grid h-[var(--nav-h)] max-w-3xl grid-cols-5">
        {tabRoutes.map((r) => (
          <li key={r.id} className="min-w-0">
            <a
              href={href(r.path)}
              aria-current={r.id === active.id ? 'page' : undefined}
              className={`flex h-full min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-xs font-medium transition-colors ${linkState(
                r.id === active.id,
              )}`}
            >
              <r.icon size={22} aria-hidden="true" />
              <span className="block max-w-full truncate">{r.label}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Desktop sidebar (1024 px and up): all eight pages. */
export function Sidebar({ active }: { active: RouteDef }) {
  return (
    <aside className="fixed inset-y-0 left-0 z-20 hidden w-60 flex-col border-r border-line bg-obsidian px-4 py-6 lg:flex">
      <div className="px-2">
        <Wordmark />
      </div>
      <nav aria-label="Main" className="mt-8 overflow-y-auto">
        <ul className="space-y-1">
          {routes.map((r) => (
            <li key={r.id}>
              <a
                href={href(r.path)}
                aria-current={r.id === active.id ? 'page' : undefined}
                className={`flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors ${linkState(
                  r.id === active.id,
                )} ${r.id === active.id ? 'bg-graphite' : ''}`}
              >
                <r.icon size={20} aria-hidden="true" />
                {r.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </aside>
  );
}
