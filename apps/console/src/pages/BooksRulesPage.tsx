// The books rules as one YAML document: how the bank and card accounts are posted to QuickBooks, and the month-end
// settings. The same editor as the Household Budget's Rules tab. A document that does not pass the checks is not saved,
// and the page says what is wrong.

import { useEffect, useState } from 'react';
import { BooksShell } from './BooksShell.js';
import { apiFetch } from '../api.js';

const EXAMPLE = `accounts:
  - { id: chequing-1234, qbo_account: Chequing, kind: chequing }
  - { id: card-5678, qbo_account: "Invented Card (5678)", kind: card }
posting:
  balance_sheet_account_types: [Bank, Credit Card]
  require_class_for_locations: [Second Location]
  memo: "From bank download – Row {id}"
month_end:
  locations: { first: First Location, second: Second Location }
  card_statement_ends: [2026-01-27, 2026-02-27]`;

export interface RulesClient {
  load(): Promise<{ yaml: string }>;
  save(yaml: string): Promise<void>;
}

async function errorText(res: Response): Promise<string> {
  try {
    const d = await res.json() as { error?: string };
    if (d.error) return d.error;
  } catch { /* fall through */ }
  return `HTTP ${res.status}`;
}

export const booksRulesClient: RulesClient = {
  async load() {
    const res = await apiFetch('/api/books/rules');
    if (!res.ok) throw new Error(await errorText(res));
    return await res.json() as { yaml: string };
  },
  async save(yaml) {
    const res = await apiFetch('/api/books/rules', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ yaml }) });
    if (!res.ok) throw new Error(await errorText(res));
  },
};

export function BooksRulesEditor({ client = booksRulesClient }: { client?: RulesClient }) {
  const [loaded, setLoaded] = useState(false);
  const [text, setText] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    client.load().then(
      ({ yaml }) => { if (current) { setText(yaml); setSaved(yaml); setLoaded(true); } },
      (err: unknown) => { console.error('books rules load failed', err); if (current) setLoadError(err instanceof Error ? err.message : 'Could not load the rules.'); },
    );
    return () => { current = false; };
  }, [client]);

  async function save() {
    setBusy(true); setError(null); setMessage(null);
    try {
      await client.save(text);
      setSaved(text);
      setMessage('Saved.');
    } catch (err) {
      console.error('books rules save failed', err);
      setError(err instanceof Error ? err.message : 'Could not save the rules.');
    }
    setBusy(false);
  }

  if (loadError) return <p className="bud-error" role="alert">{loadError}</p>;
  if (!loaded) return <p className="bud-hint" role="status">Loading…</p>;
  return (
    <section className="dash-card" aria-labelledby="books-rules-h">
      <h2 id="books-rules-h" className="dash-card-title">Books rules</h2>
      <p className="bud-hint">
        How your bank and card accounts are posted to QuickBooks (<code>accounts</code>, <code>posting</code>) and the
        month-end settings (<code>month_end</code>). Write the QuickBooks account names as QuickBooks shows them.
      </p>
      <p className="bud-hint">
        Nothing is saved unless the whole document is valid; the message says what to fix. Rules apply to what is posted
        from now on, never to entries already in QuickBooks.
      </p>
      <textarea className="bud-input bud-rules" aria-label="Books rules, as YAML" spellCheck={false} value={text} placeholder={EXAMPLE}
        onChange={e => { setText(e.target.value); setMessage(null); }} />
      {error && <p className="bud-error" role="alert">{error}</p>}
      {message && <p className="bud-ok" role="status">{message}</p>}
      <div className="bud-row">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || text === saved} onClick={() => void save()}>{busy ? 'Saving…' : 'Save rules'}</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy || text === saved} onClick={() => { setText(saved); setError(null); }}>Undo changes</button>
      </div>
    </section>
  );
}

export default function BooksRulesPage() {
  return (
    <BooksShell active="/books/rules">
      <div className="bud-scroll">
        <div className="bud-body">
          <BooksRulesEditor />
        </div>
      </div>
    </BooksShell>
  );
}
