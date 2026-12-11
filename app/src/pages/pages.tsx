import { Suspense, lazy, useState, type ReactNode } from 'react';
import type { PageId } from '../app/routes';
import { dateEyebrow, greeting } from '../domain/greeting';
import { DoubleFlowIcon } from '../ui/icons/DoubleFlowIcon';
import { Card, Eyebrow, PageTitle, Unavailable, type PlannedItem } from '../ui/primitives';

// Loaded on demand: the local database and validation code stay out of the initial bundle.
const DataSettings = lazy(() => import('./settings/DataSettings'));
const AccountSettings = lazy(() => import('./account/AccountSettings'));

// M1 placeholder content. Milestones from docs/ROADMAP.md; features from docs/PAGE_SPECIFICATIONS.md.

type PageContent = { eyebrow: string; title: string; intro: string; items: readonly PlannedItem[] };

const content: Record<Exclude<PageId, 'today'>, PageContent> = {
  train: {
    eyebrow: 'Training',
    title: 'Train',
    intro: 'Plan, perform and review sessions with prescriptions, rest timing and history.',
    items: [
      { label: 'Session plan and logging (guided or full)', milestone: 'M4' },
      { label: 'Automatic rest timer', milestone: 'M4' },
      { label: 'Exercise history', milestone: 'M4' },
      { label: 'Runs, sports and mobility activities', milestone: 'M4' },
    ],
  },
  fuel: {
    eyebrow: 'Nutrition',
    title: 'Fuel',
    intro: 'Daily calories and protein, one-tap meals and hydration.',
    items: [
      { label: 'Calorie and protein targets', milestone: 'M5' },
      { label: 'One-tap meals and custom foods', milestone: 'M5' },
      { label: 'Hydration log', milestone: 'M5' },
    ],
  },
  recover: {
    eyebrow: 'Recovery',
    title: 'Recover',
    intro: 'Recovery metrics, daily check-in and mobility.',
    items: [
      { label: 'Recovery metrics (manual entry)', milestone: 'M5' },
      { label: 'Check-in with explained recommendation', milestone: 'M5' },
      { label: 'Mobility routines', milestone: 'M5', icon: <DoubleFlowIcon size={20} /> },
    ],
  },
  progress: {
    eyebrow: 'Progress',
    title: 'Progress',
    intro: 'Trends across strength, physique and endurance from your actual records.',
    items: [
      { label: 'Bodyweight trend', milestone: 'M6' },
      { label: 'Strength and endurance history', milestone: 'M6' },
      { label: 'Private progress photos', milestone: 'M6' },
    ],
  },
  coach: {
    eyebrow: 'Coaching',
    title: 'Coach',
    intro: 'Current strategy, decisions and reviewed program changes.',
    items: [
      { label: 'Decision history', milestone: 'M6' },
      { label: 'Check-in export with privacy preview', milestone: 'M6' },
      { label: 'Review coaching proposals', milestone: 'M6' },
    ],
  },
  schedule: {
    eyebrow: 'Planning',
    title: 'Schedule',
    intro: 'Week, day and month views of training, recovery and meal prep.',
    items: [
      { label: 'Week, day and month views', milestone: 'M6' },
      { label: 'Training phases and equipment', milestone: 'M6' },
      { label: 'Calendar export (.ics)', milestone: 'M6' },
    ],
  },
  settings: {
    eyebrow: 'Preferences',
    title: 'Settings',
    intro: 'Account, sync, units, appearance and data.',
    items: [
      { label: 'Sync between devices', milestone: 'M3' },
      { label: 'Units, appearance and dashboard', milestone: 'M6' },
    ],
  },
};

function TodayPage() {
  // Rendered once per visit; the greeting uses local time and no personal identifiers.
  const [now] = useState(() => new Date());
  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <Eyebrow>{dateEyebrow(now)}</Eyebrow>
        <PageTitle>{greeting(now)}</PageTitle>
        <p className="text-stone">Strength. Discipline. Excellence.</p>
      </header>
      <Card>
        <Eyebrow>Your next action</Eyebrow>
        <p className="mt-2 text-sm text-stone">
          Not yet available. Your plan, check-in and meals will appear here once training and nutrition are built.
        </p>
      </Card>
      <Unavailable
        title="Coming to Today"
        items={[
          { label: 'Next action (training, meals, recovery)', milestone: 'M4' },
          { label: 'Daily check-in', milestone: 'M4' },
          { label: 'Configurable modules and weekly objectives', milestone: 'M4' },
        ]}
      />
    </div>
  );
}

function PlaceholderPage({ page, children }: { page: PageContent; children?: ReactNode }) {
  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <Eyebrow>{page.eyebrow}</Eyebrow>
        <PageTitle>{page.title}</PageTitle>
        <p className="text-stone">{page.intro}</p>
      </header>
      {children}
      <Unavailable title="Planned for this page" items={page.items} />
    </div>
  );
}

export function Page({ id }: { id: PageId }) {
  if (id === 'today') return <TodayPage />;
  if (id === 'settings') {
    return (
      <PlaceholderPage page={content.settings}>
        <Suspense fallback={<p className="text-sm text-stone">Loading data tools…</p>}>
          <AccountSettings />
          <DataSettings />
        </Suspense>
      </PlaceholderPage>
    );
  }
  return <PlaceholderPage page={content[id]} />;
}
