// The Posting tab: what happened to each approved row, and what posting each waiting row would do. Nothing here sends
// anything to QuickBooks (ADR-109, stage 2): rows are only ever posted by a later stage.

import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { BooksShell } from './BooksShell.js';
import { apiFetch } from '../api.js';
import { STATE_LABEL, detailText, toCsv, visible, type Filter, type PostingData, type PostingRow } from './books-posting.js';

export interface PostingClient { load(): Promise<PostingData> }

export const postingClient: PostingClient = {
  async load() {
    const res = await apiFetch('/api/books/posting');
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try { const d = await res.json() as { error?: string }; if (d.error) message = d.error; } catch { /* keep the status */ }
      throw new Error(message);
    }
    return await res.json() as PostingData;
  },
};

const FILTERS: Array<{ id: Filter; label: string }> = [{ id: 'all', label: 'All' }, { id: 'posted', label: 'Posted' }, { id: 'not_posted', label: 'Not posted' }];
const PILL: Record<PostingRow['state'], string> = { posted: 'confirmed', waiting: 'pending', manual: 'provisional', failed: 'failed', skipped: 'cancelled' };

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

  useEffect(() => {
    let current = true;
    client.load().then(
      d => { if (current) setData(d); },
      (err: unknown) => { console.error('books posting load failed', err); if (current) setError(err instanceof Error ? err.message : 'Could not load the posting list.'); },
    );
    return () => { current = false; };
  }, [client]);

  if (error) return <p className="bud-error" role="alert">{error}</p>;
  if (!data) return <p className="bud-hint" role="status">Loading…</p>;
  const { setup, counts, waiting } = data;
  const rows = visible(data.rows, filter);
  return (
    <section className="dash-card" aria-labelledby="books-posting-h">
      <h2 id="books-posting-h" className="dash-card-title">Posting to QuickBooks</h2>
      <p className="bud-hint" role="note">
        Nothing is sent to QuickBooks from Curia yet. This shows what happened to each row you approved, and what posting
        each waiting row would do.
      </p>
      {setup.rules !== 'ok' && (
        <p className="bud-error" role="alert">{setup.rulesProblem} <Link to="/books/rules">Open Rules</Link></p>
      )}
      {setup.rules === 'ok' && !setup.quickbooks.connected && <p className="bud-error" role="alert">{setup.quickbooks.message}</p>}
      <p className="bud-hint" aria-label="Counts">
        {counts.posted} posted · {counts.waiting} waiting
        {counts.waiting > 0 && setup.rules === 'ok' && setup.quickbooks.connected ? ` (${waiting.ready} ready, ${waiting.needsPerson} need you, ${waiting.skipped} already in QuickBooks)` : ''}
        {' · '}{counts.manual} to enter by hand · {counts.failed} failed · {counts.skipped} skipped
      </p>
      <div className="bud-row">
        {FILTERS.map(f => (
          <button key={f.id} type="button" className={`btn btn-sm ${filter === f.id ? 'btn-primary' : 'btn-secondary'}`} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>
        ))}
        <button type="button" className="btn btn-secondary btn-sm" disabled={rows.length === 0} onClick={() => download(rows)}>Download list</button>
      </div>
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
                  <td style={{ fontSize: 12, maxWidth: 420, wordBreak: 'break-word' }}>{detailText(r)}</td>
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
