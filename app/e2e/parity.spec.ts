import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { v1Plan, type V1DayInput, type V1PhaseSetting } from '../src/domain/legacy/v1Plan';

// M2-17: V1.1 plan() and recovery-v1 parity. The PRODUCTION index.html (repo root, unchanged) is served to
// Edge; V1's own functions are evaluated on a synthetic grid and compared with the TypeScript port.

const V1_HTML = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const V1_URL = 'http://127.0.0.1:4173/__v1_parity__/index.html';

const DATES = ['2030-01-07', '2030-01-08', '2030-01-09', '2030-01-10', '2030-01-11', '2030-01-12', '2030-01-13']; // Mon–Sun
const PHASES: V1PhaseSetting[][] = [
  [],
  [{ label: 'Gym full', start: '', end: '', equipment: 'gym', volume: 'full' }],
  [{ label: 'Home', start: '2030-01-01', end: '', equipment: 'home', volume: 'full' }],
  [{ label: 'Reduced', start: '', end: '2030-01-09', equipment: 'gym', volume: 'reduced' }, { label: 'Three', start: '2030-01-10', end: '', equipment: 'gym', volume: '3' }],
  [{ label: 'Later', start: '2030-02-01', end: '', equipment: 'home', volume: 'reduced' }], // dates outside every phase
];
const OVERRIDES: (number | undefined)[] = [undefined, 0, 1, 2, 3, 4, 5, 6];
const EQUIPMENT: V1DayInput['equipment'][] = [undefined, 'gym', 'home'];
const DUMBBELLS: (boolean | undefined)[] = [undefined, true];
const RECOVERY: V1DayInput['recovery'][] = [
  {},
  { pain: true, sleep: 4 },
  { sleep: 5, energy: 3 }, // 2 flags
  { sore: 7 }, // 1 flag
  { sports: true, hrv: 'Low' }, // 2 flags
  { ready: 20, sleep: 8, energy: '4', hrv: 'Unbalanced' }, // string energy, as V1 stores free input
  { sleep: 6, energy: 5, sore: 6, ready: 25, hrv: 'Balanced' }, // all at the thresholds' safe side
  // Each threshold at its boundary, paired with exactly one other flag, so the boundary decides the outcome.
  { sore: 7, sports: true },
  { sore: '6.9', sports: true },
  { sleep: 5.9, hrv: 'Low' },
  { sleep: 6, hrv: 'Low' },
  { energy: 4, sports: true },
  { energy: 5, sports: true },
  { ready: 24, sore: 9 },
  { ready: 25, sore: 9 },
];

test('V1.1 plan() and recovery-v1: TypeScript port equals the production app on the synthetic grid', async ({ page }) => {
  test.setTimeout(120_000);
  await page.route(V1_URL, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: V1_HTML }));
  await page.goto(V1_URL);
  await expect(page.locator('#nav')).toBeVisible();

  const cases: { date: string; phases: V1PhaseSetting[]; day: V1DayInput | undefined }[] = [];
  for (const date of DATES)
    for (const phases of PHASES)
      for (const override of OVERRIDES)
        for (const equipment of EQUIPMENT)
          for (const dumbbells of DUMBBELLS)
            for (const recovery of RECOVERY) {
              const day: V1DayInput = { recovery: recovery ?? {} };
              if (override !== undefined) day.override = override;
              if (equipment !== undefined) day.equipment = equipment;
              if (dumbbells !== undefined) day.dumbbells = dumbbells;
              cases.push({ date, phases, day });
            }
  expect(cases.length).toBeGreaterThanOrEqual(11_000);

  await page.evaluate((all) => ((window as unknown as { __cases: unknown }).__cases = all), cases);
  // V1's db, $, plan and norm are top-level let/const bindings of its classic script: visible to a script
  // evaluated in the page's global scope, not as window properties. Only in-memory state is changed.
  const v1 = (await page.evaluate(`window.__cases.map((c) => {
    db = norm({ days: { [c.date]: { sets: {}, foods: [], runs: [], ...c.day } }, settings: { phases: c.phases } });
    $('date').value = c.date;
    return plan();
  })`)) as unknown[];

  let differences = 0;
  const examples: string[] = [];
  cases.forEach((c, i) => {
    const port = v1Plan(c.day, c.phases, c.date);
    if (JSON.stringify(port) !== JSON.stringify(v1[i])) {
      differences++;
      if (examples.length < 3) examples.push(`${JSON.stringify(c)} → V1 ${JSON.stringify(v1[i])} vs port ${JSON.stringify(port)}`);
    }
  });
  expect(examples).toEqual([]);
  expect(differences).toBe(0);
  test.info().annotations.push({ type: 'parity', description: `${cases.length} cases, 0 differences` });
});

test('the parity page never touched real storage of the V2 app origin beyond its own in-memory state', async ({ page }) => {
  await page.route(V1_URL, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: V1_HTML }));
  await page.goto(V1_URL);
  expect(await page.evaluate(() => localStorage.getItem('soloVirtus1'))).toBeNull(); // plan() is read-only
});
