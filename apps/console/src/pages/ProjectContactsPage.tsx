// A project's Contacts tab (ADR-103): who is on the project, in what role. A contact can be on several
// projects. Being listed here gives them no extra trust with the assistant.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import {
  CONTACT_ROLES, projectContactsClient, type ContactRole, type PickableContact, type ProjectContactsClient,
} from './project-contacts-data.js';
import type { VentureLoad } from './venture-data.js';
import { pathNames } from './venture-utils.js';

type Data = Extract<Awaited<ReturnType<ProjectContactsClient['loadProject']>>, { state: 'ok' }>['data'];
const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');
const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);
const SHOWN = 8;

const matches = (c: PickableContact, query: string): boolean =>
  [c.displayName, c.organization, c.primaryEmail].some(v => v?.toLowerCase().includes(query));

export function ProjectContacts({ nodeId, client = projectContactsClient }: { nodeId: string; client?: ProjectContactsClient }) {
  const [load, setLoad] = useState<VentureLoad<Data> | null>(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(0);
  const id = useId();

  // Only the latest answer is applied.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadProject(nodeId);
    if (asked.current === mine) setLoad(result);
  }, [client, nodeId]);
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
  const node = data?.nodes.find(n => n.id === nodeId) ?? null;
  const here = new Set(data?.contacts.map(c => c.contactId) ?? []);
  const wanted = query.trim().toLowerCase();
  const found = wanted && data ? data.everyone.filter(c => !here.has(c.id) && matches(c, wanted)).slice(0, SHOWN) : [];

  return (
    <ProjectsShell active="contacts" nodeId={nodeId}>
      <ProjectsGate load={load} />
      {data && !node && <p className="dash-card-quiet">This project no longer exists. <Link to="/projects">Back to all projects</Link>.</p>}
      {data && node && (
        <section className="bud-card" aria-labelledby={`${id}-h`}>
          <div className="bud-card-head">
            <div>
              <h2 id={`${id}-h`} className="bud-card-title">Contacts for {pathNames(data.nodes, node.id)}</h2>
              <p className="bud-hint">{data.contacts.length} on this project. Assign a whole company at once under <Link to="/contacts/organizations">organizations</Link>.</p>
            </div>
          </div>
          <label className="bud-field" htmlFor={`${id}-q`}><span>Add someone</span>
            <input id={`${id}-q`} className="bud-input" type="search" placeholder="Name, organization or email…" value={query} onChange={e => setQuery(e.target.value)} />
          </label>
          {wanted && (found.length === 0
            ? <p className="dash-card-quiet">No one else matches.</p>
            : <ul className="ven-tree">{found.map(c => (
              <li key={c.id} className="pc-row">
                <div className="org-who">
                  <div>{c.displayName}</div>
                  <div className="bud-hint">{[c.organization, c.primaryEmail].filter(Boolean).join(' · ')}</div>
                </div>
                <button type="button" className="btn btn-secondary btn-sm pc-last" disabled={busy} aria-label={`Add ${c.displayName}`}
                  onClick={() => void change(() => client.add(nodeId, c.id)).then(() => setQuery(''))}>Add</button>
              </li>
            ))}</ul>)}
          {error && <p className="bud-error" role="alert">{error}</p>}
          {data.contacts.length === 0
            ? <p className="dash-card-quiet">No contacts yet.</p>
            : <ul className="ven-tree">{data.contacts.map(c => (
              <li key={c.contactId} className="pc-row">
                <div className="org-who">
                  <div>{c.name}</div>
                  <div className="bud-hint">{[c.organization, c.email].filter(Boolean).join(' · ')}</div>
                </div>
                <select className="bud-input" aria-label={`Role of ${c.name}`} value={c.role ?? ''} disabled={busy}
                  onChange={e => void change(() => client.setRole(nodeId, c.contactId, (e.target.value || null) as ContactRole | null))}>
                  <option value="">No role</option>
                  {CONTACT_ROLES.map(r => <option key={r} value={r}>{capital(r)}</option>)}
                </select>
                <button type="button" className="btn btn-secondary btn-sm pc-last" disabled={busy} aria-label={`Remove ${c.name}`}
                  onClick={() => void change(() => client.remove(nodeId, c.contactId))}>Remove</button>
              </li>
            ))}</ul>}
        </section>
      )}
    </ProjectsShell>
  );
}

export default function ProjectContactsRoute() {
  const { nodeId } = useParams({ from: '/authed/projects/$nodeId/contacts' });
  return <ProjectContacts nodeId={nodeId} />;
}
