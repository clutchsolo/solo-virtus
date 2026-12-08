import { useEffect, useId, useRef, useState } from 'react';
import type { LedgerRow } from '../../data/db';
import {
  confirmLegacyImport,
  interruptedImports,
  planUndoImport,
  previewLegacyImport,
  resumeLegacyImport,
  undoLegacyImport,
  type LegacyPreview,
  type UndoPlan,
} from '../../data/legacyImport';
import { SUPPORTED, checkFileSize } from '../../domain/backup/limits';
import { Card, Eyebrow } from '../../ui/primitives';
import { getRepo, readFile, ui } from './dataAccess';

// Settings → Data → Import a V1 backup (M2b). Preview first; nothing is written until the owner confirms.
// V1 storage is never read or changed here: only a V1 backup FILE is imported.

type State =
  | { kind: 'idle' }
  | { kind: 'busy'; message: string }
  | { kind: 'preview'; preview: LegacyPreview }
  | { kind: 'undo-preview'; plan: UndoPlan }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string; issues?: { path: string; message: string }[] };

const LABEL: Record<string, string> = {
  new: 'new',
  identical: 'already here',
  conflict: 'conflicts (kept aside)',
  'parent-conflict': 'kept aside with their parent',
  deleted: 'deleted here (not restored)',
  'parent-deleted': 'skipped (parent deleted here)',
};
const V1_LIMIT_MB = SUPPORTED.maxV1ImportBytes / 1024 / 1024;

export default function V1Import() {
  const ids = { file: useId(), aliases: useId() };
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [ledgers, setLedgers] = useState<{ open: LedgerRow[]; done: LedgerRow[]; conflicts: number }>({ open: [], done: [], conflicts: 0 });
  const fileRef = useRef<HTMLInputElement>(null);
  const aliasRef = useRef<HTMLInputElement>(null);

  async function refresh() {
    // Only reads an existing database; nothing is created by visiting this screen.
    if (!(await indexedDB.databases?.())?.some((d) => d.name === 'sv2-registry')) return setLedgers({ open: [], done: [], conflicts: 0 });
    const repo = await getRepo();
    const all = (await repo.db.import_ledger.toArray()).filter((l) => l.kind === 'v1-import');
    const conflicts = (await repo.db.import_conflicts.toArray()).filter((c) => c.status === 'open').length;
    setLedgers({ open: await interruptedImports(repo), done: all.filter((l) => l.status === 'complete'), conflicts });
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
      setState({ kind: 'error', message: (e as Error).message });
    }
    await refresh().catch(() => undefined);
  };

  async function onPreview() {
    const f = fileRef.current?.files?.[0];
    if (!f) return setState({ kind: 'error', message: 'Choose a V1 backup file first.' });
    const a = aliasRef.current?.files?.[0];
    await run('Checking the backup…', async () => {
      // Sizes are checked before the files are read into memory (F11).
      checkFileSize(f, SUPPORTED.maxV1ImportBytes, 'The V1 backup', 'It cannot be imported safely in this app.');
      if (a) checkFileSize(a, SUPPORTED.maxSmallFileBytes, 'The mapping file', 'Check that you chose the right file.');
      const repo = await getRepo();
      const p = await previewLegacyImport(repo, await readFile(f), f.name, a ? await a.text() : null);
      return p.ok ? { kind: 'preview', preview: p } : { kind: 'error', message: `${f.name} was not imported: ${p.reason}`, ...(p.issues ? { issues: p.issues } : {}) };
    });
  }
  const progress = (done: number, total: number) => setState({ kind: 'busy', message: `Importing… step ${done} of ${total}` });
  const onConfirm = (p: LegacyPreview) =>
    run('Importing…', async () => {
      const r = await confirmLegacyImport(await getRepo(), p, progress);
      return { kind: 'done', message: r.status === 'nothing-to-import' ? 'Nothing new: everything in this backup is already here.' : `Imported ${r.written} records. The original file is kept exactly as provided.` };
    });
  const onResume = (id: string) =>
    run('Resuming…', async () => {
      const r = await resumeLegacyImport(await getRepo(), id, progress);
      return { kind: 'done', message: `Import finished (${r.written} records written in total).` };
    });
  const onUndoPreview = (id: string) => run('Checking what undo would change…', async () => ({ kind: 'undo-preview', plan: await planUndoImport(await getRepo(), id) }));
  const onUndo = (plan: UndoPlan) =>
    run('Undoing the import…', async () => {
      const r = await undoLegacyImport(await getRepo(), plan.ledgerId, { expectedCounter: plan.changeCounter });
      return { kind: 'done', message: `Import undone: ${r.outcome.tombstoned} records removed (kept in history), ${r.outcome.kept.length} kept because they were edited or are used by later records.` };
    });

  return (
    <Card>
      <Eyebrow>Data</Eyebrow>
      <h2 className={ui.h2}>Import a V1 backup</h2>
      <p className={ui.note}>
        Bring history from the current app (V1.1) by choosing a backup file exported from it. You will see a preview first. The original file is stored unchanged, nothing in V1 is
        changed, and nothing is uploaded. Files up to {V1_LIMIT_MB} MB are supported.
      </p>

      <div className="mt-4 space-y-3">
        <div>
          <label htmlFor={ids.file} className={ui.label}>
            V1 backup file (.json)
          </label>
          <input ref={fileRef} id={ids.file} type="file" accept="application/json,.json" className={ui.file} />
        </div>
        <div>
          <label htmlFor={ids.aliases} className={ui.label}>
            Exercise name mapping (.json, optional)
          </label>
          <input ref={aliasRef} id={ids.aliases} type="file" accept="application/json,.json" className={ui.file} />
        </div>
        <button type="button" className={ui.secondary} onClick={() => void onPreview()}>
          Preview import
        </button>
      </div>

      {ledgers.open.map((l) => (
        <div key={l.id} role="alert" className={`mt-4 ${ui.alert}`}>
          <p>
            An import {l.status === 'undoing' ? 'undo' : ''} stopped part-way ({l.cursor} of {l.total_chunks} steps). Nothing is half-written; you can continue or undo it.
          </p>
          <div className="mt-2 flex flex-wrap gap-3">
            {l.status === 'applying' && (
              <button type="button" className={ui.primary} onClick={() => void onResume(l.id)}>
                Continue import
              </button>
            )}
            <button type="button" className={ui.secondary} onClick={() => void onUndoPreview(l.id)}>
              Undo this import
            </button>
          </div>
        </div>
      ))}

      <div aria-live="polite" className="mt-4 space-y-3">
        {state.kind === 'busy' && (
          <p role="status" className="text-sm text-stone">
            {state.message}
          </p>
        )}
        {state.kind === 'error' && (
          <div role="alert" className={ui.alert}>
            <p>{state.message}</p>
            {state.issues && (
              <ul className="mt-2 list-disc pl-5">
                {state.issues.slice(0, 50).map((i, n) => (
                  <li key={n}>
                    <code className="text-stone">{i.path}</code>: {i.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {state.kind === 'done' && (
          <p role="status" className={ui.status}>
            {state.message}
          </p>
        )}
        {state.kind === 'preview' && <ImportPreview p={state.preview} onConfirm={() => void onConfirm(state.preview)} onCancel={() => setState({ kind: 'idle' })} />}
        {state.kind === 'undo-preview' && (
          <section aria-label="Undo preview" className={ui.box}>
            <p className="text-sm text-marble">
              Undo would remove {state.plan.tombstone.length} imported records (they stay in history and are never hard-deleted).
            </p>
            {state.plan.kept.length > 0 && (
              <p className="text-sm text-marble">
                {state.plan.kept.length} records stay: {[...new Set(state.plan.kept.map((k) => k.reason))].join('; ')}.
              </p>
            )}
            {state.plan.conflictsToDiscard > 0 && <p className="text-sm text-stone">{state.plan.conflictsToDiscard} records kept aside by this import will be discarded.</p>}
            <div className="flex flex-wrap gap-3">
              <button type="button" className={ui.primary} onClick={() => void onUndo(state.plan)}>
                Undo import
              </button>
              <button type="button" className={ui.secondary} onClick={() => setState({ kind: 'idle' })}>
                Cancel
              </button>
            </div>
          </section>
        )}
      </div>

      {(ledgers.done.length > 0 || ledgers.conflicts > 0) && (
        <div className="mt-4 border-t border-line pt-3">
          {ledgers.conflicts > 0 && <p className="text-sm text-marble">{ledgers.conflicts} imported records conflict with existing ones and are kept aside (not counted) until you review them.</p>}
          <ul className="mt-2 space-y-2">
            {ledgers.done.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-3 text-sm text-stone">
                <span>
                  {String(l.details.file_name ?? 'V1 backup')} · imported {l.created_at.slice(0, 10)}
                </span>
                <button type="button" className={ui.secondary} onClick={() => void onUndoPreview(l.id)}>
                  Undo…
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

function ImportPreview({ p, onConfirm, onCancel }: { p: LegacyPreview; onConfirm: () => void; onCancel: () => void }) {
  const unmapped = [...new Set(p.mapping.unmapped)];
  return (
    <section aria-label="V1 import preview" className={ui.box}>
      <p className="text-sm font-semibold text-marble">
        {p.fileName} <span className="font-normal text-stone">({(p.byteLength / 1024).toFixed(0)} KB)</span>
      </p>
      {p.previousImports.length > 0 && <p className="text-sm text-stone">This exact file was imported before; only what is missing would be added.</p>}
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
                  .map(([k, n]) => `${n} ${LABEL[k] ?? k}`)
                  .join(' · ')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {p.rejects.length > 0 && (
        <details className="text-sm text-marble">
          <summary className="min-h-11 cursor-pointer py-2">{p.rejects.length} entries cannot be imported (reasons)</summary>
          <ul className="max-h-48 list-disc overflow-y-auto pl-5 text-stone">
            {p.rejects.slice(0, 200).map((r, i) => (
              <li key={i}>
                <code>{r.path}</code>: {r.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
      {Object.keys(p.missingFromSource).length > 0 && (
        <p className="text-sm text-marble">
          Already here but not in this file (kept, review for double counting): {Object.entries(p.missingFromSource).map(([t, n]) => `${n} ${t.replace(/_/g, ' ')}`).join(', ')}.
        </p>
      )}
      <p className="text-sm text-stone">
        Exercise names: {p.mapping.mapped} matched, {p.mapping.related} linked as related, {unmapped.length} kept as V1 names, {p.mapping.ambiguous.length} ambiguous (kept as V1 names).
      </p>
      {p.notImported.length > 0 && <p className="text-sm text-stone">Not imported: {p.notImported.join(', ')}.</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" className={ui.primary} onClick={onConfirm} disabled={p.toWrite === 0}>
          {p.toWrite === 0 ? 'Nothing to import' : 'Import'}
        </button>
        <button type="button" className={ui.secondary} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}
