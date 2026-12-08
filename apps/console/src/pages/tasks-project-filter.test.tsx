// @vitest-environment happy-dom
// The Tasks page names each task's project and can show one project, or only tasks under none.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('../components/Sidebar.js', () => ({ Sidebar: () => <nav /> }));
vi.mock('../components/Topbar.js', () => ({ Topbar: () => <header />, TopbarSearch: () => <input />, TopbarDivider: () => <hr /> }));
vi.mock('../hooks/useTheme.js', () => ({ useTheme: () => ['light', () => undefined] }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => () => undefined, useSearch: () => ({}) }));
const task = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, agentId: 'coordinator', title, intentAnchor: '', description: null, status: 'open', owner: 'ceo', priority: 50,
  dueAt: null, source: 'ceo', sourceAgentId: null, tags: [], manualOnly: false, projectId: null, projectName: null,
  waitingOnContactId: null, waitingOnContactName: null, waitingOnText: null, parentTaskId: null, blockedByTaskId: null,
  nextWakeAt: null, progress: {}, errorBudget: {}, conversationId: null, createdAt: '2030-01-01', updatedAt: '2030-01-01',
  ...extra,
});
vi.mock('../api.js', () => ({
  apiFetch: async () => ({
    ok: true,
    json: async () => ({ tasks: [task('1', 'Call the bank', { manualOnly: true, projectId: 'p1', projectName: 'Atlas' }), task('2', 'Renew passport')] }),
  }),
}));

import TasksPage from './TasksPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('projects on the Tasks page', () => {
  it('shows the project name and filters by it', async () => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => { root.render(<TasksPage />); });
    const rows = () => [...host.querySelectorAll('tbody tr')].map(r => r.textContent ?? '');
    expect(rows().find(r => r.includes('Call the bank'))).toContain('Atlas');
    const select = host.querySelector<HTMLSelectElement>('#tasks-project-filter')!;
    const choose = (value: string) => act(async () => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await choose('p1');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain('Call the bank');
    await choose('none');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain('Renew passport');
  });
});
