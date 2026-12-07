import type { ReactNode } from 'react';

// Shared primitives: compact cards, restrained borders, tokens from DESIGN_SYSTEM.md.

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-xl border border-line bg-graphite p-4 ${className}`}>{children}</section>;
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="text-xs font-semibold uppercase tracking-[0.16em] text-bronze">{children}</p>;
}

export function PageTitle({ children }: { children: ReactNode }) {
  return (
    <h1 id="page-title" tabIndex={-1} className="font-display text-4xl leading-tight font-semibold text-marble">
      {children}
    </h1>
  );
}

export type PlannedItem = { label: string; milestone: string; icon?: ReactNode };

/** Clearly labelled unavailable state: nothing here pretends to work. */
export function Unavailable({ title, items }: { title: string; items: readonly PlannedItem[] }) {
  return (
    <Card>
      <h2 className="text-sm font-semibold text-marble">{title}</h2>
      <p className="mt-1 text-sm text-stone">Not yet available. Nothing on this page is recorded or saved yet.</p>
      <ul className="mt-3 divide-y divide-line">
        {items.map((item) => (
          <li key={item.label} className="flex items-center gap-3 py-2.5">
            {item.icon && (
              <span className="text-stone" aria-hidden="true">
                {item.icon}
              </span>
            )}
            <span className="min-w-0 flex-1 text-sm text-marble">{item.label}</span>
            <span className="tabular shrink-0 rounded-md border border-line px-2 py-0.5 text-xs text-stone">
              {item.milestone}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
