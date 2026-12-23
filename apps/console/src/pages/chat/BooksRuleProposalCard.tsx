// What the assistant proposes to change in the books rules, drawn from what the server stored, not from what the
// assistant said. Nothing changes until the owner presses Apply or replies "yes".

import type { BooksRuleChange, BooksRuleProposal, Json } from './books-rule-proposal-client.js';

/** A value in words the owner can read: text in quotes, a map as "key: value, key: value", a list joined. */
export function valueText(v: Json): string {
  if (v === null) return 'nothing';
  if (typeof v === 'string') return `“${v}”`;
  if (Array.isArray(v)) return v.map(valueText).join(', ');
  if (typeof v === 'object') return Object.entries(v).map(([k, x]) => `${k}: ${typeof x === 'string' ? x : valueText(x)}`).join(', ');
  return String(v);
}

const where = (path: string[]): string => path.join(' › ');

export function changeText(c: BooksRuleChange): { verb: string; text: string } {
  if (c.op === 'add') return { verb: 'Add', text: `${valueText(c.value)} to ${where(c.path)}` };
  if (c.op === 'remove') return c.value === null
    ? { verb: 'Remove', text: `${where(c.path)}${c.was === null ? '' : ` (now ${valueText(c.was)})`}` }
    : { verb: 'Remove', text: `${valueText(c.value)} from ${where(c.path)}` };
  return { verb: 'Set', text: `${where(c.path)} to ${valueText(c.value)}${c.was === null ? '' : ` (was ${valueText(c.was)})`}` };
}

export function BooksRuleProposalCard({ proposal, outcome, error, busy, blocked = null, onApply, onDiscard, onDismiss }: {
  proposal: BooksRuleProposal | null; outcome: string | null; error: string | null; busy: boolean;
  /** Why applying has to wait, such as unsaved edits on screen. */
  blocked?: string | null;
  onApply: () => void; onDiscard: () => void; onDismiss: () => void;
}) {
  if (!proposal) {
    if (!outcome && !error) return null;
    return (
      <div className="chat-proposal" role="status">
        {outcome && <span>{outcome}</span>}
        {error && <span className="bud-error">{error}</span>}
        <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss}>Close</button>
      </div>
    );
  }
  return (
    <section className="chat-proposal is-waiting" aria-labelledby="books-rule-proposal-h">
      <h2 id="books-rule-proposal-h" className="dash-card-title">Proposed rule changes: {proposal.changes.length}</h2>
      <p className="bud-hint">Nothing has changed yet. Reply “yes” or press Apply.</p>
      <ul className="bud-rule-changes">
        {proposal.changes.map((c, i) => {
          const { verb, text } = changeText(c);
          return <li key={i}><strong>{verb}</strong> {text}</li>;
        })}
      </ul>
      {blocked && <p className="bud-error" role="alert">{blocked}</p>}
      {error && <p className="bud-error" role="alert">{error}</p>}
      <div className="bud-row">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || blocked !== null} onClick={onApply}>{busy ? 'Working…' : 'Apply'}</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onDiscard}>Discard</button>
      </div>
    </section>
  );
}
