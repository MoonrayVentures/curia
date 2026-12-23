// The Posting tab: what happened to each approved row, what posting each waiting row would do, and the Post button, the
// only way anything is sent to QuickBooks (ADR-109). Posting is never automatic here, and never without a confirmation.

import { useCallback, useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { BooksShell } from './BooksShell.js';
import { apiFetch } from '../api.js';
import { POST_SLICE, STATE_LABEL, detailText, runText, toCsv, visible, type Filter, type PostRun, type PostingData, type PostingRow } from './books-posting.js';

export interface PostingClient {
  load(): Promise<PostingData>;
  post(): Promise<PostRun>;
  check(batchId: string, rowId: string): Promise<{ outcome: 'posted' | 'not_found' }>;
  drop(batchId: string, rowId: string): Promise<void>;
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await apiFetch(path, body === undefined && path === '/api/books/posting'
    ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try { const d = await res.json() as { error?: string }; if (d.error) message = d.error; } catch { /* keep the status */ }
    throw new Error(message);
  }
  return await res.json() as T;
}

export const postingClient: PostingClient = {
  load: () => call<PostingData>('/api/books/posting'),
  post: () => call<PostRun>('/api/books/posting/post'),
  check: (batchId, rowId) => call('/api/books/posting/check', { batchId, rowId }),
  drop: async (batchId, rowId) => { await call('/api/books/posting/drop', { batchId, rowId }); },
};

const FILTERS: Array<{ id: Filter; label: string }> = [{ id: 'all', label: 'All' }, { id: 'posted', label: 'Posted' }, { id: 'not_posted', label: 'Not posted' }];
const PILL: Record<PostingRow['state'], string> = { posted: 'confirmed', waiting: 'pending', checking: 'provisional', manual: 'provisional', failed: 'failed', skipped: 'cancelled' };

function download(rows: PostingRow[]) {
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'books-posting.csv';
  a.click();
  URL.revokeObjectURL(url);
}

export function PostingView({ client = postingClient }: { client?: PostingClient }) {
  const [data, setData] = useState<PostingData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let current = true;
    client.load().then(
      d => { if (current) { setData(d); setError(null); } },
      (err: unknown) => { console.error('books posting load failed', err); if (current) setError(err instanceof Error ? err.message : 'Could not load the posting list.'); },
    );
    return () => { current = false; };
  }, [client, version]);

  /** Runs one action, shows what happened, and reads the list again whether it worked or not: it may have done part of it. */
  const act = useCallback(async (work: () => Promise<string>) => {
    setBusy(true); setNote(null); setConfirming(false);
    try {
      setNote({ text: await work(), error: false });
    } catch (err) {
      console.error('books posting action failed', err);
      setNote({ text: err instanceof Error ? err.message : 'That did not work.', error: true });
    }
    setBusy(false);
    setVersion(v => v + 1);
  }, []);

  if (error) return <p className="bud-error" role="alert">{error}</p>;
  if (!data) return <p className="bud-hint" role="status">Loading…</p>;
  const { setup, counts, waiting } = data;
  const rows = visible(data.rows, filter);
  const usable = setup.rules === 'ok' && setup.quickbooks.connected;
  const ready = usable ? waiting.ready : 0;
  const slice = Math.min(ready, POST_SLICE);
  return (
    <section className="dash-card" aria-labelledby="books-posting-h">
      <h2 id="books-posting-h" className="dash-card-title">Posting to QuickBooks</h2>
      <p className="bud-hint" role="note">
        Pressing Post creates entries in your QuickBooks for the rows you approved. Nothing is posted until you press it, and a
        row that needs you is never sent. Each entry is checked in QuickBooks first so none is made twice.
      </p>
      {setup.rules !== 'ok' && (
        <p className="bud-error" role="alert">{setup.rulesProblem} <Link to="/books/rules">Open Rules</Link></p>
      )}
      {setup.rules === 'ok' && !setup.quickbooks.connected && <p className="bud-error" role="alert">{setup.quickbooks.message}</p>}
      <p className="bud-hint" aria-label="Counts">
        {counts.posted} posted · {counts.waiting} waiting
        {counts.waiting > 0 && usable ? ` (${waiting.ready} ready, ${waiting.needsPerson} need you, ${waiting.skipped} already in QuickBooks)` : ''}
        {counts.checking > 0 ? ` · ${counts.checking} to check` : ''}
        {' · '}{counts.manual} to enter by hand · {counts.failed} failed · {counts.skipped} skipped
      </p>
      <div className="bud-row">
        {!confirming && (
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || slice === 0} onClick={() => setConfirming(true)}>
            {slice === 0 ? 'Post approved rows' : ready > slice ? `Post ${slice} of ${ready} ready rows` : `Post ${slice} ready row${slice === 1 ? '' : 's'}`}
          </button>
        )}
        {FILTERS.map(f => (
          <button key={f.id} type="button" className={`btn btn-sm ${filter === f.id ? 'btn-primary' : 'btn-secondary'}`} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>
        ))}
        <button type="button" className="btn btn-secondary btn-sm" disabled={rows.length === 0} onClick={() => download(rows)}>Download list</button>
      </div>
      {confirming && (
        <div className="chat-proposal is-waiting" role="alertdialog" aria-label="Confirm posting">
          <p>
            This creates up to {slice} entr{slice === 1 ? 'y' : 'ies'} in your QuickBooks. It is the real thing: to undo one you
            delete it in QuickBooks. Rows that need you are not sent.
          </p>
          <div className="bud-row">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void act(async () => runText(await client.post()))}>Post now</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      )}
      {note && <p className={note.error ? 'bud-error' : 'bud-ok'} role={note.error ? 'alert' : 'status'}>{note.text}</p>}
      {rows.length === 0 ? <p className="bud-hint">Nothing to show here.</p> : (
        <div className="records-table-wrap">
          <table className="records-table">
            <thead><tr><th>Date</th><th>Description</th><th style={{ textAlign: 'right' }}>Amount</th><th>State</th><th>Details</th></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={`${r.batchId}/${r.rowId}`}>
                  <td style={{ whiteSpace: 'nowrap' }}>{r.date}</td>
                  <td style={{ maxWidth: 280, wordBreak: 'break-word' }}>{r.description}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{r.amount}</td>
                  <td><span className={`status-pill ${PILL[r.state]}`}>{STATE_LABEL[r.state]}</span></td>
                  <td style={{ fontSize: 12, maxWidth: 420, wordBreak: 'break-word' }}>
                    {detailText(r)}
                    {r.state === 'checking' && (
                      <div className="bud-row">
                        <button type="button" className="btn btn-secondary btn-sm" disabled={busy}
                          onClick={() => void act(async () => (await client.check(r.batchId, r.rowId)).outcome === 'posted'
                            ? 'It is in QuickBooks, and is now recorded here.' : 'Not found in QuickBooks. Look there too before dropping it.')}>Check QuickBooks</button>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={busy}
                          title="Forget this attempt so the row can be posted again. Nothing in QuickBooks is changed."
                          onClick={() => void act(async () => { await client.drop(r.batchId, r.rowId); return 'Dropped. The row is waiting again.'; })}>Drop attempt</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function BooksPostingPage() {
  return (
    <BooksShell active="/books/posting">
      <div className="bud-scroll">
        <div className="bud-body">
          <PostingView />
        </div>
      </div>
    </BooksShell>
  );
}
