// Projects → Suggested to-dos (ADR-106): what was picked out of email, waiting for a yes or no, and which mailboxes are
// read for it. Everything quoted from a sender is shown as plain text.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import { suggestionsClient, type Approval, type Suggestion, type SuggestionsClient, type SuggestionsData } from './suggestions-data.js';
import type { VentureLoad, VentureNode } from './venture-data.js';
import { pathNames } from './venture-utils.js';

const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');

function Row({ suggestion, nodes, busy, onAdd, onDismiss }: {
  suggestion: Suggestion; nodes: VentureNode[]; busy: boolean; onAdd: (approval: Approval) => void; onDismiss: () => void;
}) {
  const [title, setTitle] = useState(suggestion.title);
  const [projectId, setProjectId] = useState(suggestion.projectId ?? '');
  const [dueOn, setDueOn] = useState(suggestion.dueOn ?? '');
  const id = `sug-${suggestion.number}`;
  return (
    <li className="ven-task">
      <form
        onSubmit={e => { e.preventDefault(); onAdd({ projectId: projectId || null, title, dueOn: dueOn || null }); }}
      >
        <div className="ven-task-row">
          <span className="ven-kind">{suggestion.number}</span>
          <input className="bud-input" aria-label={`To-do ${suggestion.number}`} maxLength={160} value={title} onChange={e => setTitle(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
          <label htmlFor={`${id}-p`} className="bud-hint">Project</label>
          <select id={`${id}-p`} className="bud-input" value={projectId} onChange={e => setProjectId(e.target.value)}>
            <option value="">No project (a task)</option>
            {nodes.map(n => <option key={n.id} value={n.id}>{pathNames(nodes, n.id).join(' / ')}</option>)}
          </select>
          <label htmlFor={`${id}-d`} className="bud-hint">Due</label>
          <input id={`${id}-d`} type="date" className="bud-input" value={dueOn} onChange={e => setDueOn(e.target.value)} />
          <span className="ven-actions">
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || title.trim() === ''}>Add</button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onDismiss}>Dismiss</button>
          </span>
        </div>
      </form>
      <p className="bud-hint ven-task-notes">
        {suggestion.reason} From {suggestion.fromAddress}: “{suggestion.subject}”{suggestion.mailbox ? ` (in ${suggestion.mailbox})` : ''}
      </p>
    </li>
  );
}

export function SuggestedTodos({ client = suggestionsClient }: { client?: SuggestionsClient }) {
  const [load, setLoad] = useState<VentureLoad<SuggestionsData> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(0);

  // Only the latest answer is applied.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.load();
    if (asked.current === mine) setLoad(result);
  }, [client]);
  useEffect(() => { void refresh(); }, [refresh]);

  async function change(work: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(said(err));
    }
    await refresh();
    setBusy(false);
  }

  const data = load?.state === 'ok' ? load.data : null;
  return (
    <ProjectsShell active="suggestions">
      <ProjectsGate load={load} />
      {data && (
        <>
          <section className="dash-card" aria-labelledby="sug-h">
            <div>
              <h2 id="sug-h" className="dash-card-title">Suggested to-dos</h2>
              <p className="bud-hint">
                {data.suggestions.length === 0 ? 'Nothing is waiting.' : `${data.suggestions.length} waiting.`} Nothing is added until you say so.
              </p>
            </div>
            {error && <p className="bud-error" role="alert">{error}</p>}
            <ul className="ven-task-list">
              {data.suggestions.map(s => (
                <Row
                  key={s.number} suggestion={s} nodes={data.nodes} busy={busy}
                  onAdd={approval => void change(() => client.add(s.number, approval))}
                  onDismiss={() => void change(() => client.dismiss(s.number))}
                />
              ))}
            </ul>
          </section>
          <section className="dash-card" aria-labelledby="sug-mail-h">
            <div>
              <h2 id="sug-mail-h" className="dash-card-title">Mailboxes to read</h2>
              <p className="bud-hint">
                For each one switched on, new mail from other people is read by a small model, which costs a little per email.
                Older mail is not read. A summary is emailed to you once a day.
              </p>
            </div>
            {data.mailboxes.length === 0 && <p className="dash-card-quiet">No mailbox is connected yet.</p>}
            <ul className="ven-task-list">
              {data.mailboxes.map(m => (
                <li key={m.id} className="ven-task">
                  <label className="ven-check">
                    <input type="checkbox" checked={m.suggestTodos} disabled={busy} onChange={e => void change(() => client.setMailbox(m.id, e.target.checked))} />
                    <span className="ven-task-title">{m.address ?? m.name}</span>
                  </label>
                  <span className="bud-hint">{m.ownerKind === 'agent' ? 'Your assistant’s' : 'Yours'}</span>
                  {m.problem && <p className="bud-error" role="alert">{m.problem}</p>}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </ProjectsShell>
  );
}

export default function SuggestedTodosPage() {
  return <SuggestedTodos />;
}
