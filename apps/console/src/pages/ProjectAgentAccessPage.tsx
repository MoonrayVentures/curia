// A project's Agent access tab (ADR-109): which agents may see the project in the knowledge graph. A new project starts with
// the Project Manager only. Agents not ticked cannot find the project, its facts, or who is on it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from '@tanstack/react-router';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import { ventureGraphAccessClient, type GraphAccess, type VentureGraphAccessClient } from './venture-graph-access-data.js';
import type { VentureLoad } from './venture-data.js';
import { pathNames } from './venture-utils.js';

const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');
/** `contacts` → `Contacts`; `ceo-inbox` → `Ceo inbox`. */
const nice = (name: string): string => { const t = name.replace(/-/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };

export function ProjectAgentAccess({ nodeId, client = ventureGraphAccessClient }: { nodeId: string; client?: VentureGraphAccessClient }) {
  const [load, setLoad] = useState<VentureLoad<GraphAccess> | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const asked = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadAccess(nodeId);
    if (asked.current === mine) setLoad(result);
  }, [client, nodeId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const data = load?.state === 'ok' ? load.data : null;
  const node = data?.nodes.find(n => n.id === nodeId) ?? null;

  async function toggle(name: string, on: boolean) {
    if (!data) return;
    const next = on ? [...data.agents, name] : data.agents.filter(a => a !== name);
    setBusy(true);
    setNote(null);
    try {
      const saved = await client.save(nodeId, next);
      setLoad({ state: 'ok', data: { ...data, agents: saved.agents, available: saved.available } });
      setNote({ kind: 'ok', text: 'Saved. The knowledge graph catches up within a moment.' });
    } catch (err) {
      setNote({ kind: 'error', text: said(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ProjectsShell active="access" nodeId={nodeId}>
      <ProjectsGate load={load} />
      {data && (
        <section className="dash-card" aria-labelledby="ven-access-h">
          <h2 id="ven-access-h" className="dash-card-title">Agent access{node ? ` · ${pathNames(data.nodes, nodeId).join(' › ')}` : ''}</h2>
          <p className="bud-hint">Which agents can see this project in the knowledge graph: its name, its place in the tree, its purpose, who is on it and what is known about it. Agents you leave unticked cannot find any of it.</p>
          {note && <p className={note.kind === 'error' ? 'bud-error' : 'bud-hint'} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</p>}
          {data.available.length === 0
            ? <p className="dash-card-quiet">No agent can read the knowledge graph.</p>
            : (
              <ul className="ven-tree">
                {data.available.map(a => (
                  <li key={a.name}>
                    <label className="ven-item">
                      <input type="checkbox" checked={data.agents.includes(a.name)} disabled={busy} aria-label={nice(a.name)}
                        onChange={e => void toggle(a.name, e.target.checked)} />
                      <span><strong>{nice(a.name)}</strong> <span className="bud-hint">{a.description}</span></span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
        </section>
      )}
    </ProjectsShell>
  );
}

export default function ProjectAgentAccessRoute() {
  const { nodeId } = useParams({ from: '/authed/projects/$nodeId/access' });
  return <ProjectAgentAccess nodeId={nodeId} />;
}
