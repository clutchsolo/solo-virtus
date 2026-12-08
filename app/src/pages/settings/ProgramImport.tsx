import { useEffect, useId, useRef, useState } from 'react';
import { openProfileDb, type SvDb } from '../../data/db';
import { ImmutableError, PreviewIntegrityError, ProfileMismatchError, StalePreviewError, StorageFullError } from '../../data/errors';
import { confirmProgramImport, previewProgramImport, type ValidPreview } from '../../data/programImport';
import { REGISTRY_DB, ensureDefaultProfile, listProfiles, unlistedProfileDatabases, type ProfileEntry } from '../../data/profiles';
import { Repository } from '../../data/repo';
import { Card, Eyebrow } from '../../ui/primitives';

// Settings → Data → Program import (O-2, M2a). Loaded lazily, so the database and validation code are
// not part of the initial bundle. Preview first; nothing is written until the owner confirms.

type Ready = { profile: ProfileEntry; db: SvDb; repo: Repository };
type Phase =
  | { kind: 'idle' }
  | { kind: 'busy'; message: string }
  | { kind: 'preview'; preview: ValidPreview; fileName: string }
  | { kind: 'invalid'; issues: { path: string; message: string }[]; fileName: string }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string };

const STATUS_TEXT: Record<string, string> = {
  'new-program': 'New program. Importing creates its first version.',
  'new-version': 'Changed program. Importing creates a new version; earlier versions stay unchanged.',
  'identical-current': 'Already imported. This is the current version, so nothing will change.',
  'identical-older': 'Identical to an earlier version. Nothing will change and the earlier version is not reactivated.',
  'identical-deleted': 'Identical to a version that was deleted. Nothing will change.',
};

const OPEN_ERRORS: Record<string, string> = {
  'update-required': 'This data was saved by a newer version of SOLO Virtus. Reload the page to update. Nothing was changed.',
  blocked: 'Another SOLO Virtus tab is using an older version of the data. Close other tabs, then reload.',
  closed: 'SOLO Virtus was updated in another tab. Reload this page to continue.',
};

function localToday(now = new Date()): string {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/** Plain-language storage status for this device (never throws). */
async function describeStorage(): Promise<string> {
  try {
    // Read-only: merely visiting Settings must not create the registry database.
    const exists = (await indexedDB.databases?.())?.some((d) => d.name === REGISTRY_DB) ?? false;
    const has = exists && (await listProfiles()).length > 0;
    const unlisted = exists ? (await unlistedProfileDatabases()).length : 0;
    const persisted = (await navigator.storage?.persisted?.()) ?? false;
    const est = await navigator.storage?.estimate?.();
    const used = est?.usage !== undefined ? `${(est.usage / 1024 / 1024).toFixed(1)} MB used` : 'usage unknown';
    const extra = unlisted ? ` · ${unlisted} local database(s) not in the profile list (kept, not deleted)` : '';
    return `${has ? 'Local data exists on this device' : 'No local data yet'} · ${used} · ${persisted ? 'protected from automatic clearing' : 'the browser may clear it under storage pressure'}${extra}`;
  } catch (e) {
    return (e as Error).message;
  }
}

async function openDefault(onClosed: () => void): Promise<Ready> {
  const profile = await ensureDefaultProfile();
  const r = await openProfileDb(profile.dbName, { onClosedByOtherTab: onClosed });
  if (r.status === 'ready') return { profile, db: r.db, repo: new Repository(r.db, profile.profileId) };
  throw new Error(r.status === 'error' ? `Could not open local data: ${String((r.error as Error)?.message ?? r.error)}` : OPEN_ERRORS[r.status]);
}

export default function ProgramImport() {
  const ids = { file: useId(), date: useId(), restore: useId(), restoreProgram: useId(), heading: useId() };
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [effectiveFrom, setEffectiveFrom] = useState(localToday);
  const [restoreDeleted, setRestoreDeleted] = useState(false);
  const [restoreProgram, setRestoreProgram] = useState(false);
  const [storage, setStorage] = useState<string>('Checking…');
  const ready = useRef<Ready | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const onClosed = () => {
    ready.current = null;
    setPhase({ kind: 'error', message: OPEN_ERRORS.closed! });
  };

  const refreshStorage = () => void describeStorage().then(setStorage);

  useEffect(() => {
    let live = true;
    void describeStorage().then((text) => live && setStorage(text));
    return () => {
      live = false;
      ready.current?.db.close();
    };
  }, []);

  async function repo(): Promise<Repository> {
    ready.current ??= await openDefault(onClosed);
    return ready.current.repo;
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setRestoreDeleted(false);
    setRestoreProgram(false);
    setPhase({ kind: 'busy', message: 'Checking the file…' });
    try {
      const preview = await previewProgramImport(await repo(), await file.text());
      setPhase(preview.ok ? { kind: 'preview', preview, fileName: file.name } : { kind: 'invalid', issues: preview.issues, fileName: file.name });
      refreshStorage();
    } catch (e) {
      setPhase({ kind: 'error', message: (e as Error).message });
    }
  }

  async function onConfirm() {
    if (phase.kind !== 'preview') return;
    setPhase({ kind: 'busy', message: 'Importing…' });
    try {
      await navigator.storage?.persist?.().catch(() => false);
      const r = await confirmProgramImport(await repo(), phase.preview, { effectiveFrom, restoreDeletedExercises: restoreDeleted, restoreDeletedProgram: restoreProgram });
      setPhase({ kind: 'done', message: r.changed ? `Imported. This version applies from ${effectiveFrom}.` : 'No changes: this exact program content was already imported.' });
    } catch (e) {
      const message =
        e instanceof StalePreviewError || e instanceof StorageFullError || e instanceof ImmutableError || e instanceof PreviewIntegrityError || e instanceof ProfileMismatchError
          ? e.message
          : `Not imported: ${(e as Error).message}`;
      setPhase({ kind: 'error', message });
    }
    if (fileInput.current) fileInput.current.value = '';
    refreshStorage();
  }

  const reset = () => {
    setPhase({ kind: 'idle' });
    if (fileInput.current) fileInput.current.value = '';
  };

  return (
    <Card>
      <Eyebrow>Data</Eyebrow>
      <h2 id={ids.heading} className="mt-2 text-lg font-semibold text-marble">
        Import program
      </h2>
      <p className="mt-1 text-sm text-stone">
        Load a private program file (<code>solo-virtus-program</code> v1). You will see a preview first; nothing is saved until you confirm. The
        file stays on this device and nothing is uploaded.
      </p>
      <p className="mt-2 text-sm text-stone">Data on this device is stored in the browser and is not encrypted by SOLO Virtus.</p>

      <div className="mt-4">
        <label htmlFor={ids.file} className="block text-sm font-medium text-marble">
          Program file (.json)
        </label>
        <input
          ref={fileInput}
          id={ids.file}
          type="file"
          accept="application/json,.json"
          onChange={(e) => void onFile(e.target.files?.[0])}
          className="mt-2 block min-h-11 w-full rounded-lg border border-line bg-obsidian px-3 py-2 text-sm text-marble file:mr-3 file:min-h-9 file:rounded-md file:border-0 file:bg-graphite file:px-3 file:text-marble"
        />
      </div>

      <div aria-live="polite" className="mt-4 space-y-3">
        {phase.kind === 'busy' && <p className="text-sm text-stone">{phase.message}</p>}

        {phase.kind === 'invalid' && (
          <div role="alert" className="rounded-lg border border-terracotta p-3">
            <p className="text-sm font-semibold text-marble">
              {phase.fileName} was not imported: {phase.issues.length} problem{phase.issues.length === 1 ? '' : 's'} found.
            </p>
            <ul className="mt-2 max-h-64 list-disc space-y-1 overflow-y-auto pl-5 text-sm text-marble">
              {phase.issues.slice(0, 100).map((i, n) => (
                <li key={n}>
                  <code className="text-stone">{i.path}</code>: {i.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        {phase.kind === 'preview' && (
          <section aria-label="Import preview" className="space-y-3 rounded-lg border border-line p-3">
            <p className="text-sm font-semibold text-marble">
              {phase.preview.program.name} <span className="font-normal text-stone">({phase.fileName})</span>
            </p>
            <p className="text-sm text-marble">{STATUS_TEXT[phase.preview.status]}</p>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              {Object.entries(phase.preview.counts).map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-stone">{k.replace('_', ' ')}</dt>
                  <dd className="tabular text-marble">{v}</dd>
                </div>
              ))}
            </dl>
            {phase.preview.renamedExercises.length > 0 && (
              <div>
                <p className="text-sm font-medium text-marble">Renamed (history keeps the old names)</p>
                <ul className="list-disc pl-5 text-sm text-stone">
                  {phase.preview.renamedExercises.map((r) => (
                    <li key={r.key}>
                      {r.from} → {r.to}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {phase.preview.pending.length > 0 && (
              <div>
                <p className="text-sm font-medium text-marble">Still pending ({phase.preview.pending.length}): not filled in automatically</p>
                <ul className="max-h-48 list-disc overflow-y-auto pl-5 text-sm text-stone">
                  {phase.preview.pending.map((p) => (
                    <li key={p.path}>
                      <code>{p.path}</code>: {p.note}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {phase.preview.programDeleted && (
              <div className="flex min-h-11 items-center gap-3">
                <input id={ids.restoreProgram} type="checkbox" checked={restoreProgram} onChange={(e) => setRestoreProgram(e.target.checked)} className="size-5 accent-bronze" />
                <label htmlFor={ids.restoreProgram} className="text-sm text-marble">
                  This program was deleted on this device. Restore it (its history is kept)
                </label>
              </div>
            )}
            {phase.preview.deletedExercises.length > 0 && (
              <div className="flex min-h-11 items-center gap-3">
                <input id={ids.restore} type="checkbox" checked={restoreDeleted} onChange={(e) => setRestoreDeleted(e.target.checked)} className="size-5 accent-bronze" />
                <label htmlFor={ids.restore} className="text-sm text-marble">
                  Restore {phase.preview.deletedExercises.length} exercise(s) deleted on this device
                </label>
              </div>
            )}
            {phase.preview.status === 'new-program' || phase.preview.status === 'new-version' || phase.preview.programDeleted ? (
              <>
                <div>
                  <label htmlFor={ids.date} className="block text-sm font-medium text-marble">
                    Applies from
                  </label>
                  <input
                    id={ids.date}
                    type="date"
                    required
                    value={effectiveFrom}
                    onChange={(e) => setEffectiveFrom(e.target.value)}
                    className="mt-2 min-h-11 rounded-lg border border-line bg-obsidian px-3 text-sm text-marble"
                  />
                </div>
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => void onConfirm()}
                    disabled={!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)}
                    className="min-h-11 rounded-lg bg-bronze px-4 text-sm font-semibold text-obsidian disabled:opacity-50"
                  >
                    Import program
                  </button>
                  <button type="button" onClick={reset} className="min-h-11 rounded-lg border border-line px-4 text-sm font-medium text-marble">
                    Cancel
                  </button>
                </div>
              </>
            ) : (
              <button type="button" onClick={reset} className="min-h-11 rounded-lg border border-line px-4 text-sm font-medium text-marble">
                Close
              </button>
            )}
          </section>
        )}

        {phase.kind === 'done' && (
          <p role="status" className="rounded-lg border border-olive p-3 text-sm text-marble">
            {phase.message}
          </p>
        )}
        {phase.kind === 'error' && (
          <p role="alert" className="rounded-lg border border-terracotta p-3 text-sm text-marble">
            {phase.message}
          </p>
        )}
      </div>

      <p className="mt-4 border-t border-line pt-3 text-xs text-stone" data-testid="storage-status">
        Storage: {storage}
      </p>
    </Card>
  );
}
