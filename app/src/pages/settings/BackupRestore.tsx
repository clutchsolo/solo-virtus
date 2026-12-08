import { useEffect, useId, useRef, useState } from 'react';
import {
  NOT_ENCRYPTED_NOTICE,
  SnapshotSpaceError,
  confirmRestore,
  exportBackup,
  planUndoRestore,
  previewRestore,
  snapshotBytes,
  undoRestore,
  type ExportResult,
  type RestoreMode,
  type RestorePreview,
  type UndoRestorePlan,
} from '../../data/backup';
import type { LedgerRow } from '../../data/db';
import { SUPPORTED, checkFileSize } from '../../domain/backup/limits';
import { Card, Eyebrow } from '../../ui/primitives';
import { download, getRepo, readFile, ui } from './dataAccess';

// Settings → Data → Backup and restore (M2b, D14, A17–A24). Backups are complete and NOT encrypted.

type State =
  | { kind: 'idle' }
  | { kind: 'busy'; message: string }
  | { kind: 'incomplete-export'; result: ExportResult }
  | { kind: 'restore-preview'; preview: RestorePreview }
  | { kind: 'need-snapshot-download'; preview: RestorePreview; snapshot: Uint8Array }
  | { kind: 'undo-preview'; plan: UndoRestorePlan }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string };

const ACTION: Record<string, string> = {
  insert: 'added',
  'insert-tombstone': 'deleted in the backup (deletion remembered)',
  identical: 'already here',
  conflict: 'differ (kept aside)',
  'parent-conflict': 'kept aside with their parent',
  'parent-deleted': 'not added (their parent is deleted here)',
  'skip-deleted': 'deleted here (stay deleted)',
  undelete: 'deleted here, restored from the backup',
  'tombstone-local': 'deleted (as in the backup)',
  'keep-local-newer': 'kept (changed here after the backup)',
  replace: 'replaced by the backup version',
  'tombstone-missing': 'removed (not in the backup)',
  'keep-has-dependents': 'kept (other records still use them)',
  'keep-immutable': 'kept (program versions and history are never removed)',
  'keep-incomplete-backup': 'kept (the backup is incomplete, so nothing is removed)',
};

export default function BackupRestore() {
  const ids = { file: useId(), mode: useId(), typed: useId(), accept: useId(), downloaded: useId(), deleted: useId(), incomplete: useId() };
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [mode, setMode] = useState<RestoreMode>('merge');
  const [typed, setTyped] = useState('');
  const [acceptOther, setAcceptOther] = useState(false);
  const [restoreDeleted, setRestoreDeleted] = useState(false);
  const [acceptIncomplete, setAcceptIncomplete] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [restores, setRestores] = useState<LedgerRow[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  async function refresh() {
    if (!(await indexedDB.databases?.())?.some((d) => d.name === 'sv2-registry')) return setRestores([]);
    const repo = await getRepo();
    setRestores((await repo.db.import_ledger.toArray()).filter((l) => l.kind === 'restore'));
  }
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        if (live) await refresh();
      } catch {
        /* reported when an action is attempted */
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  const run = async (message: string, fn: () => Promise<State>) => {
    setState({ kind: 'busy', message });
    try {
      setState(await fn());
    } catch (e) {
      if (e instanceof SnapshotSpaceError && state.kind === 'restore-preview') setState({ kind: 'need-snapshot-download', preview: state.preview, snapshot: e.snapshot });
      else setState({ kind: 'error', message: (e as Error).message });
    }
    await refresh().catch(() => undefined);
  };

  const onExport = () =>
    run('Preparing the backup…', async () => {
      const result = await exportBackup(await getRepo());
      if (result.manifest.incomplete) return { kind: 'incomplete-export', result };
      download(result.bytes, result.fileName, 'application/zip');
      return { kind: 'done', message: `Backup saved as ${result.fileName}. It is not encrypted: keep it private.` };
    });
  async function onPreviewRestore() {
    const f = fileRef.current?.files?.[0];
    if (!f) return setState({ kind: 'error', message: 'Choose a backup file first.' });
    setTyped('');
    setAcceptOther(false);
    setAcceptIncomplete(false);
    setDownloaded(false);
    await run('Checking the backup…', async () => {
      // Size is checked before the file is read into memory (F11).
      checkFileSize(f, SUPPORTED.maxBackupBytes, 'The backup file', 'It cannot be restored safely in this app.');
      return { kind: 'restore-preview', preview: await previewRestore(await getRepo(), await readFile(f), mode, { restoreDeleted }) };
    });
  }
  const onRestore = (p: RestorePreview, snapshotDownloaded = false) =>
    run('Restoring…', async () => {
      const r = await confirmRestore(await getRepo(), p, { typedConfirmation: typed, acceptOtherProfile: acceptOther, acceptIncomplete, snapshotDownloaded });
      return { kind: 'done', message: `Restore complete (${p.mode === 'replace' ? 'replace' : 'merge'}). ${r.snapshotId ? 'A safety copy of the previous data is kept on this device for undo.' : 'Use your downloaded safety copy if you need to undo.'}` };
    });
  const onUndoPreview = (id: string) => run('Checking what undo would change…', async () => ({ kind: 'undo-preview', plan: await planUndoRestore(await getRepo(), id) }));
  const onUndo = (plan: UndoRestorePlan) =>
    run('Undoing the restore…', async () => {
      const r = await undoRestore(await getRepo(), plan.restoreId, { expectedCounter: plan.changeCounter });
      return { kind: 'done', message: `Restore undone: ${r.reverted} records returned to how they were; ${r.kept} were kept because they changed afterwards or other records use them. A copy of the data before undo is kept for redo.` };
    });

  const p = state.kind === 'restore-preview' ? state.preview : null;
  const canRestore = !!p && (p.mode !== 'replace' || typed === 'REPLACE') && (!p.crossProfile || acceptOther) && (!p.incomplete || acceptIncomplete);

  return (
    <Card>
      <Eyebrow>Data</Eyebrow>
      <h2 className={ui.h2}>Backup and restore</h2>
      <p className={ui.note}>{NOT_ENCRYPTED_NOTICE}</p>

      <div className="mt-4">
        <button type="button" className={ui.primary} onClick={() => void onExport()}>
          Export backup
        </button>
      </div>

      <div className="mt-6 space-y-3">
        <div>
          <label htmlFor={ids.file} className={ui.label}>
            Backup file to restore (.zip)
          </label>
          <input ref={fileRef} id={ids.file} type="file" accept="application/zip,.zip" className={ui.file} />
        </div>
        <fieldset>
          <legend className={ui.label}>How to restore</legend>
          <div className="mt-2 flex flex-wrap gap-x-6">
            {(['merge', 'replace'] as const).map((m) => (
              <label key={m} className="flex min-h-11 items-center gap-2 text-sm text-marble">
                <input type="radio" name={ids.mode} value={m} checked={mode === m} onChange={() => setMode(m)} className="size-5 accent-bronze" />
                {m === 'merge' ? 'Merge: add what is missing (recommended)' : 'Replace: make this device match the backup'}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex min-h-11 items-center gap-3">
          <input id={ids.deleted} type="checkbox" checked={restoreDeleted} onChange={(e) => setRestoreDeleted(e.target.checked)} className="size-5 accent-bronze" />
          <label htmlFor={ids.deleted} className="text-sm text-marble">
            Also bring back records I deleted on this device (off by default)
          </label>
        </div>
        <p className={ui.note}>Backups are limited to {SUPPORTED.maxBackupBytes / 1024 / 1024} MB.</p>
        <button type="button" className={ui.secondary} onClick={() => void onPreviewRestore()}>
          Preview restore
        </button>
      </div>

      <div aria-live="polite" className="mt-4 space-y-3">
        {state.kind === 'busy' && (
          <p role="status" className="text-sm text-stone">
            {state.message}
          </p>
        )}
        {state.kind === 'error' && (
          <p role="alert" className={ui.alert}>
            {state.message}
          </p>
        )}
        {state.kind === 'done' && (
          <p role="status" className={ui.status}>
            {state.message}
          </p>
        )}
        {state.kind === 'incomplete-export' && (
          <div role="alert" className={ui.alert}>
            <p>This backup is incomplete:</p>
            <ul className="list-disc pl-5">
              {(state.result.manifest.incomplete as { reasons: string[] }).reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            <div className="mt-2 flex flex-wrap gap-3">
              <button
                type="button"
                className={ui.primary}
                onClick={() => {
                  download(state.result.bytes, state.result.fileName, 'application/zip');
                  setState({ kind: 'done', message: `Incomplete backup saved as ${state.result.fileName} (marked incomplete inside).` });
                }}
              >
                Save incomplete backup
              </button>
              <button type="button" className={ui.secondary} onClick={() => setState({ kind: 'idle' })}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {p && (
          <section aria-label="Restore preview" className={ui.box}>
            <p className="text-sm text-marble">
              Backup from {p.exportedAt.slice(0, 10)} · {p.mode === 'replace' ? 'Replace' : 'Merge'}
            </p>
            {p.deletedHereInBackup > 0 && (
              <p className="text-sm text-marble">
                {p.restoreDeleted
                  ? `${p.deletedHereInBackup} records you deleted on this device will be restored from the backup (each change is kept in history).`
                  : `${p.deletedHereInBackup} records in this backup were deleted on this device; they stay deleted.`}
              </p>
            )}
            {p.incomplete && (
              <div className="space-y-2">
                <p className="text-sm text-marble">This backup is incomplete. It is missing: {p.incomplete.reasons.join('; ')}. Nothing on this device will be removed because of what it is missing.</p>
                <div className="flex min-h-11 items-center gap-3">
                  <input id={ids.incomplete} type="checkbox" checked={acceptIncomplete} onChange={(e) => setAcceptIncomplete(e.target.checked)} className="size-5 accent-bronze" />
                  <label htmlFor={ids.incomplete} className="text-sm text-marble">
                    I understand this backup is incomplete and want to restore what it has.
                  </label>
                </div>
              </div>
            )}
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Records by type</caption>
              <thead>
                <tr className="text-stone">
                  <th scope="col" className="py-1 font-medium">
                    Type
                  </th>
                  <th scope="col" className="py-1 font-medium">
                    What happens
                  </th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(p.counts).map(([t, c]) => (
                  <tr key={t} className="border-t border-line">
                    <th scope="row" className="py-1 font-normal text-marble">
                      {t.replace(/_/g, ' ')}
                    </th>
                    <td className="tabular py-1 text-marble">
                      {Object.entries(c)
                        .map(([k, n]) => `${n} ${ACTION[k] ?? k}`)
                        .join(' · ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {p.crossProfile && (
              <div className="flex min-h-11 items-center gap-3">
                <input id={ids.accept} type="checkbox" checked={acceptOther} onChange={(e) => setAcceptOther(e.target.checked)} className="size-5 accent-bronze" />
                <label htmlFor={ids.accept} className="text-sm text-marble">
                  This backup was made by another profile. I reviewed it and want its records added to this one.
                </label>
              </div>
            )}
            {p.mode === 'replace' && (
              <div>
                <label htmlFor={ids.typed} className={ui.label}>
                  Type REPLACE to confirm. Records not in the backup will be removed (kept in history), except program versions, history and anything other records still use.
                </label>
                <input id={ids.typed} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className="mt-2 min-h-11 rounded-lg border border-line bg-obsidian px-3 text-sm text-marble" />
              </div>
            )}
            <p className="text-sm text-stone">A safety copy of the current data is made first, so the restore can be undone.</p>
            <div className="flex flex-wrap gap-3">
              <button type="button" className={ui.primary} disabled={!canRestore} onClick={() => void onRestore(p)}>
                Restore
              </button>
              <button type="button" className={ui.secondary} onClick={() => setState({ kind: 'idle' })}>
                Cancel
              </button>
            </div>
          </section>
        )}
        {state.kind === 'need-snapshot-download' && (
          <div role="alert" className={ui.alert}>
            <p>There is not enough space on this device for the safety copy. Download it first; you will need it to undo.</p>
            <button type="button" className={`mt-2 ${ui.secondary}`} onClick={() => download(state.snapshot, 'solo-virtus-safety-copy.zip', 'application/zip')}>
              Download safety copy
            </button>
            <div className="mt-2 flex min-h-11 items-center gap-3">
              <input id={ids.downloaded} type="checkbox" checked={downloaded} onChange={(e) => setDownloaded(e.target.checked)} className="size-5 accent-bronze" />
              <label htmlFor={ids.downloaded}>I saved the safety copy</label>
            </div>
            <button type="button" className={`mt-2 ${ui.primary}`} disabled={!downloaded} onClick={() => void onRestore(state.preview, true)}>
              Restore
            </button>
          </div>
        )}
        {state.kind === 'undo-preview' && (
          <section aria-label="Undo restore preview" className={ui.box}>
            <p className="text-sm text-marble">
              Undo returns up to {state.plan.revert} records to how they were before the restore. {state.plan.keep.length} records changed afterwards and {state.plan.createdAfter} created
              afterwards are kept, as is anything other records still use. If the data changes before you confirm, you will be asked to check again.
            </p>
            {!state.plan.snapshotAvailable && <p className="text-sm text-marble">The safety copy is not on this device, so undo is not available here.</p>}
            <div className="flex flex-wrap gap-3">
              <button type="button" className={ui.primary} disabled={!state.plan.snapshotAvailable} onClick={() => void onUndo(state.plan)}>
                Undo restore
              </button>
              <button type="button" className={ui.secondary} onClick={() => setState({ kind: 'idle' })}>
                Cancel
              </button>
            </div>
          </section>
        )}
      </div>

      {restores.length > 0 && (
        <ul className="mt-4 space-y-2 border-t border-line pt-3">
          {restores.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 text-sm text-stone">
              <span>
                Restore ({String(r.details.mode)}) · {r.created_at.slice(0, 10)} · {r.status === 'undone' ? 'undone' : 'applied'}
              </span>
              {r.status === 'complete' ? (
                <button type="button" className={ui.secondary} onClick={() => void onUndoPreview(r.id)}>
                  Undo…
                </button>
              ) : r.details.redo_snapshot_id ? (
                <button
                  type="button"
                  className={ui.secondary}
                  onClick={() => void getRepo().then(async (repo) => download(await snapshotBytes(repo, r.details.redo_snapshot_id as string), 'solo-virtus-redo-copy.zip', 'application/zip'))}
                >
                  Download redo copy
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
