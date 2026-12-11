// @vitest-environment happy-dom
// A project's Agent access tab as the owner uses it: the agents that can read the graph, which are ticked, saving a change,
// and the server's words when it refuses.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, params, className, children }: { to: string; params?: Record<string, string>; className?: string; children: ReactNode }) => (
    <a className={className} href={Object.entries(params ?? {}).reduce((p, [k, v]) => p.replace(`$${k}`, v), to)}>{children}</a>
  ),
  useParams: () => ({ nodeId: 'n1' }),
}));
vi.mock('../components/Sidebar.js', () => ({ Sidebar: () => <nav aria-label="Main" /> }));
vi.mock('../components/Topbar.js', () => ({ Topbar: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../hooks/useTheme.js', () => ({ useTheme: () => ['light', () => undefined] }));

import { ProjectAgentAccess } from './ProjectAgentAccessPage.js';
import type { VentureGraphAccessClient } from './venture-graph-access-data.js';
import type { VentureNode } from './venture-data.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node: VentureNode = { id: 'n1', parentId: null, name: 'Moonray Coffee', kind: 'business', timezone: null, fiscalYearStartMonth: 1, position: 0, archivedAt: null, visionVersion: null, hasDraft: false };
const available = [{ name: 'contacts', description: 'People and companies' }, { name: 'project-manager', description: 'Projects' }];

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.restoreAllMocks(); });

const client = (over: Partial<VentureGraphAccessClient> = {}): VentureGraphAccessClient => ({
  loadAccess: vi.fn(async () => ({ state: 'ok' as const, data: { agents: ['project-manager'], available, nodes: [node] } })),
  save: vi.fn(async (_id: string, agents: string[]) => ({ agents, available })), ...over,
});
async function show(c: VentureGraphAccessClient) {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(<ProjectAgentAccess nodeId="n1" client={c} />); });
}
const box = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;

describe('a project\'s agent access', () => {
  it('shows the agents that can read the graph, with only the chosen ones ticked', async () => {
    await show(client());
    expect(box('Project manager').checked).toBe(true);
    expect(box('Contacts').checked).toBe(false);
    expect(host.textContent).toContain('Moonray Coffee');
  });

  it('saves the new list when an agent is ticked or unticked', async () => {
    const c = client();
    await show(c);
    await act(async () => { box('Contacts').click(); });
    expect(c.save).toHaveBeenCalledWith('n1', ['project-manager', 'contacts']);
    expect(host.textContent).toContain('Saved');
    await act(async () => { box('Project manager').click(); });
    expect(c.save).toHaveBeenLastCalledWith('n1', ['contacts']);
  });

  it('says what the server refused, and keeps the list as it was', async () => {
    const c = client({ save: vi.fn(async () => { throw new Error('email-composer cannot read the knowledge graph'); }) });
    await show(c);
    await act(async () => { box('Contacts').click(); });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('cannot read the knowledge graph');
    expect(box('Contacts').checked).toBe(false);
  });
});
