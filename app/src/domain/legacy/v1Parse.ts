import { isLocalDate } from '../dates';

// V1 backup parser (M2b, A6/A17/A18). A strict port of V1.1 `clean()` WITHOUT its coercions:
// V1 turns a missing number into 0; here missing stays missing (null) and an explicit 0 stays 0.
// Invalid items are rejected one by one with a reason (V1 would refuse the whole file); the file is
// rejected only when it is not a V1 backup at all. Values are kept exactly as entered (`text`).
// Pure: no I/O. Photo data URLs are decoded to their original bytes and type-checked.

export type Entry = { text: string; value: number | null };
export type V1Set = { index: number; w: Entry | null; r: Entry | null; rir: Entry | null; done: boolean };
export type V1Exercise = { name: string; order: number; sets: V1Set[] };
export type V1Food = { index: number; name: string | null; cal: Entry | null; protein: Entry | null };
export type V1Run = { index: number; kind: string | null; mins: Entry | null; miles: Entry | null; hr: Entry | null; effort: Entry | null };
export type V1Recovery = Partial<Record<'sleep' | 'score' | 'ready' | 'rhr' | 'baseline' | 'energy' | 'sore', Entry>> & {
  hrv?: string;
  sports?: boolean;
  pain?: boolean;
};
export type V1Day = {
  date: string;
  exercises: V1Exercise[];
  foods: V1Food[];
  runs: V1Run[];
  recovery: V1Recovery;
  weight: Entry | null;
  notes: string | null;
  override: number | null;
  equipment: 'gym' | 'home' | null;
  dumbbells: boolean | null;
};
export type V1Photo = { index: number; date: string | null; mediaType: string; bytes: Uint8Array };
export type V1Phase = { label: string; start: string | null; end: string | null; equipment: 'gym' | 'home'; volume: 'full' | '3' | 'reduced' };
export type Reject = { path: string; reason: string };
export type V1Backup = {
  days: V1Day[];
  photos: V1Photo[];
  targets: Partial<Record<'cal' | 'protein' | 'goal', Entry>> | null;
  settings: { phases: V1Phase[]; noPhases: boolean } | null;
  rejects: Reject[];
  notImported: string[];
};
export type ParseV1Result = { ok: true; backup: V1Backup } | { ok: false; reason: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A number-like V1 field: absent/''/null → null; numeric (number or numeric string) → value; else invalid. */
function entry(v: unknown): Entry | null | 'invalid' {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? { text: String(v), value: v } : 'invalid';
  if (typeof v === 'string') {
    const t = v.trim();
    return t !== '' && Number.isFinite(Number(t)) ? { text: v, value: Number(t) } : 'invalid';
  }
  return 'invalid';
}
/** A free-text V1 field (set load or reps): kept as typed; numeric value only when purely numeric. */
function text(v: unknown): Entry | null {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v);
  const t = s.trim();
  return { text: s, value: t !== '' && Number.isFinite(Number(t)) ? Number(t) : null };
}

const MAGIC: Record<string, (b: Uint8Array) => boolean> = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x),
  'image/webp': (b) => String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP',
  'image/gif': (b) => String.fromCharCode(...b.slice(0, 4)) === 'GIF8',
};
/** Does the content really start like the declared image type? (Never trust the declared type alone.) */
export const imageMatches = (mediaType: string, bytes: Uint8Array) => !!MAGIC[mediaType]?.(bytes);
export const IMAGE_TYPES = Object.keys(MAGIC);

function decodeBase64(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function parseV1Backup(textContent: string): ParseV1Result {
  let x: unknown;
  try {
    x = JSON.parse(textContent);
  } catch (e) {
    return { ok: false, reason: `The file is not valid JSON (${(e as Error).message}).` };
  }
  if (!isObj(x) || !isObj(x.days)) return { ok: false, reason: 'This file is not a SOLO Virtus V1 backup (no "days" object).' };
  const rejects: Reject[] = [];
  const reject = (path: string, reason: string) => rejects.push({ path, reason });
  const days: V1Day[] = [];

  for (const [date, raw] of Object.entries(x.days)) {
    const at = `days.${date}`;
    if (!isLocalDate(date)) {
      reject(at, 'not a real calendar date; the whole day was skipped');
      continue;
    }
    if (!isObj(raw)) {
      reject(at, 'day is not an object');
      continue;
    }
    const exercises: V1Exercise[] = [];
    if (raw.sets !== undefined && raw.sets !== null && !isObj(raw.sets)) reject(`${at}.sets`, 'sets are not an object');
    else {
      Object.entries((raw.sets as Record<string, unknown>) ?? {}).forEach(([name, list], order) => {
        if (!Array.isArray(list)) return reject(`${at}.sets.${name}`, 'not a list of sets');
        const sets: V1Set[] = [];
        list.forEach((s, index) => {
          if (s === null) return; // a gap in V1: the set number is kept by `index`
          if (!isObj(s)) return reject(`${at}.sets.${name}.${index}`, 'set is not an object');
          const rir = entry(s.rir);
          if (rir === 'invalid') return reject(`${at}.sets.${name}.${index}.rir`, 'RIR is not a number');
          sets.push({ index, w: text(s.w), r: text(s.r), rir, done: s.done === true });
        });
        exercises.push({ name, order, sets });
      });
    }
    const foods: V1Food[] = [];
    if (raw.foods !== undefined && raw.foods !== null && !Array.isArray(raw.foods)) reject(`${at}.foods`, 'food diary is not a list');
    else
      ((raw.foods as unknown[]) ?? []).forEach((f, index) => {
        if (!isObj(f)) return reject(`${at}.foods.${index}`, 'food entry is not an object');
        const cal = entry(f.cal);
        const protein = entry(f.protein);
        if (cal === 'invalid') return reject(`${at}.foods.${index}.cal`, 'calories is not a number');
        if (protein === 'invalid') return reject(`${at}.foods.${index}.protein`, 'protein is not a number');
        foods.push({ index, name: f.name === undefined || f.name === null ? null : String(f.name), cal, protein });
      });
    const runs: V1Run[] = [];
    if (raw.runs !== undefined && raw.runs !== null && !Array.isArray(raw.runs)) reject(`${at}.runs`, 'activities are not a list');
    else
      ((raw.runs as unknown[]) ?? []).forEach((r, index) => {
        if (!isObj(r)) return reject(`${at}.runs.${index}`, 'activity is not an object');
        const fields = { mins: entry(r.mins), miles: entry(r.miles), hr: entry(r.hr), effort: entry(r.effort) };
        const bad = Object.entries(fields).find(([, v]) => v === 'invalid');
        if (bad) return reject(`${at}.runs.${index}.${bad[0]}`, `${bad[0]} is not a number`);
        runs.push({ index, kind: r.kind === undefined || r.kind === null ? null : String(r.kind), ...(fields as Record<'mins' | 'miles' | 'hr' | 'effort', Entry | null>) });
      });
    const recovery: V1Recovery = {};
    const rec = isObj(raw.recovery) ? raw.recovery : {};
    for (const k of ['sleep', 'score', 'ready', 'rhr', 'baseline', 'energy', 'sore'] as const) {
      const e = entry(rec[k]);
      if (e === 'invalid') reject(`${at}.recovery.${k}`, `${k} is not a number`);
      else if (e) recovery[k] = e;
    }
    if (rec.hrv !== undefined && rec.hrv !== null && rec.hrv !== '') recovery.hrv = String(rec.hrv);
    if (rec.sports !== undefined && rec.sports !== null) recovery.sports = !!rec.sports;
    if (rec.pain !== undefined && rec.pain !== null) recovery.pain = !!rec.pain;
    let weight = entry(raw.weight);
    if (weight === 'invalid') {
      reject(`${at}.weight`, 'weight is not a number');
      weight = null;
    }
    const o = raw.override;
    let override: number | null = null;
    if (o !== undefined && o !== null && o !== '') {
      if (Number.isInteger(Number(o)) && Number(o) >= 0 && Number(o) <= 6) override = Number(o);
      else reject(`${at}.override`, 'workout override is not a weekday number 0–6');
    }
    let equipment: V1Day['equipment'] = null;
    if (raw.equipment === 'gym' || raw.equipment === 'home') equipment = raw.equipment;
    else if (raw.equipment !== undefined && raw.equipment !== null && raw.equipment !== '') reject(`${at}.equipment`, 'equipment is neither "gym" nor "home"');
    days.push({
      date,
      exercises,
      foods,
      runs,
      recovery,
      weight,
      notes: raw.notes === undefined || raw.notes === null || raw.notes === '' ? null : String(raw.notes),
      override,
      equipment,
      dumbbells: raw.dumbbells === undefined || raw.dumbbells === null ? null : !!raw.dumbbells,
    });
  }

  const photos: V1Photo[] = [];
  if (x.photos !== undefined && x.photos !== null && !Array.isArray(x.photos)) reject('photos', 'photos are not a list');
  else
    ((x.photos as unknown[]) ?? []).forEach((p, index) => {
      const at = `photos.${index}`;
      if (!isObj(p) || typeof p.src !== 'string') return reject(at, 'photo has no image data');
      const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/.exec(p.src);
      if (!m) return reject(at, 'photo is not an embedded JPEG/PNG/WebP/GIF image');
      const bytes = decodeBase64(m[2]!.replace(/\s/g, ''));
      if (!bytes || bytes.length === 0) return reject(at, 'photo data is not valid base64');
      if (!imageMatches(m[1]!, bytes)) return reject(at, `photo content is not a real ${m[1]} image`);
      photos.push({ index, date: isLocalDate(p.date) ? (p.date as string) : null, mediaType: m[1]!, bytes });
    });

  let targets: V1Backup['targets'] = null;
  if (isObj(x.targets)) {
    targets = {};
    for (const k of ['cal', 'protein', 'goal'] as const) {
      const e = entry(x.targets[k]);
      if (e === 'invalid') reject(`targets.${k}`, `${k} is not a number`);
      else if (e) targets[k] = e;
    }
  }
  let settings: V1Backup['settings'] = null;
  if (isObj(x.settings)) {
    const phases: V1Phase[] = [];
    if (Array.isArray(x.settings.phases))
      x.settings.phases.forEach((ph, i) => {
        if (!isObj(ph)) return reject(`settings.phases.${i}`, 'phase is not an object');
        const start = isLocalDate(ph.start) ? (ph.start as string) : null;
        const end = isLocalDate(ph.end) ? (ph.end as string) : null;
        if ((ph.start && !start) || (ph.end && !end)) reject(`settings.phases.${i}`, 'phase date is not a real calendar date; kept as open-ended');
        phases.push({
          label: ph.label === undefined || ph.label === null ? '' : String(ph.label),
          start,
          end,
          equipment: ph.equipment === 'home' ? 'home' : 'gym',
          volume: ph.volume === '3' || ph.volume === 'reduced' ? ph.volume : 'full',
        });
      });
    settings = { phases, noPhases: x.settings.noPhases === true };
  }
  const notImported = Object.keys(x).filter((k) => !['days', 'photos', 'targets', 'settings'].includes(k));
  days.sort((a, b) => (a.date < b.date ? -1 : 1));
  return { ok: true, backup: { days, photos, targets, settings, rejects, notImported } };
}
