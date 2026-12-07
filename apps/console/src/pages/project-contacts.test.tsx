// @vitest-environment happy-dom
// The Contacts tab and the organization review as the owner uses them: adding by search, and applying
// only the rows selected.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => <a className={className} href={to}>{children}</a>,
  useParams: () => ({ nodeId: 'n1' }),
}));
vi.mock('../components/Sidebar.js', () => ({ Sidebar: () => <nav aria-label="Main" /> }));
vi.mock('../components/Topbar.js', () => ({ Topbar: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../hooks/useTheme.js', () => ({ useTheme: () => ['light', () => undefined] }));

import { ProjectContacts } from './ProjectContactsPage.js';
import { ContactOrganizations } from './ContactOrganizationsPage.js';
import type { DomainRow, ProjectContactsClient } from './project-contacts-data.js';
import type { VentureNode } from './venture-data.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node: VentureNode = { id: 'n1', parentId: null, name: 'ShopLead', kind: 'business', timezone: null, fiscalYearStartMonth: 1, position: 0, archivedAt: null, visionVersion: null, hasDraft: false };
const ann = { id: 'c1', displayName: 'Ann Lee', organization: 'Acme', primaryEmail: 'ann@acme.com', kind: 'person' };
const row = (domain: string, over: Partial<DomainRow> = {}): DomainRow =>
  ({ domain, people: 1, names: ['Someone'], suggestedName: 'Name', suggestedFrom: 'website', organization: null, projectId: null, reviewed: false, ...over });

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.restoreAllMocks(); });

function client(over: Partial<ProjectContactsClient> = {}): ProjectContactsClient {
  return {
    loadProject: vi.fn(async () => ({ state: 'ok' as const, data: { contacts: [], everyone: [ann], nodes: [node] } })),
    add: vi.fn(async () => ({ ok: true as const })), setRole: vi.fn(async () => ({ ok: true as const })), remove: vi.fn(async () => ({ ok: true as const })),
    loadDomains: vi.fn(async () => ({ state: 'ok' as const, data: { domains: [], nodes: [node] } })),
    suggest: vi.fn(async () => ({ suggested: 0, remaining: 0 })),
    apply: vi.fn(async () => ({ named: 1, assigned: 1 })), ...over,
  };
}
async function show(element: ReactNode) {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(element); });
}
const type = async (input: HTMLInputElement | HTMLSelectElement, value: string) => {
  await act(async () => {
    const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
};
const press = async (name: string) => {
  const button = [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)!;
  await act(async () => { button.click(); });
};

describe('Contacts tab', () => {
  it('finds a contact and adds them to the project', async () => {
    const c = client();
    await show(<ProjectContacts nodeId="n1" client={c} />);
    expect(host.textContent).toContain('No contacts yet.');
    await type(host.querySelector('input[type="search"]')!, 'acme');
    await press('Add Ann Lee');
    expect(c.add).toHaveBeenCalledWith('n1', 'c1');
  });
});

describe('Organization review', () => {
  it('starts with website-settled rows selected and applies only what is selected', async () => {
    const domains = [row('acme.com', { suggestedName: 'Acme' }), row('tiny.io', { suggestedName: 'Tiny', suggestedFrom: 'address' })];
    const c = client({ loadDomains: vi.fn(async () => ({ state: 'ok' as const, data: { domains, nodes: [node] } })) });
    await show(<ContactOrganizations client={c} />);
    expect(host.textContent).toContain('guessed from the address');
    await type(host.querySelector('select[aria-label="Project for acme.com"]')!, 'n1');
    await press('Apply 1 selected');
    expect(c.apply).toHaveBeenCalledWith([{ domain: 'acme.com', organization: 'Acme', projectId: 'n1' }]);
    expect(host.textContent).toContain('1 contacts given an organization');
  });

  it('looks names up until none are left', async () => {
    let named = false;
    const c = client({
      loadDomains: vi.fn(async () => ({ state: 'ok' as const, data: { domains: [row('acme.com', named ? {} : { suggestedName: null, suggestedFrom: null })], nodes: [node] } })),
      suggest: vi.fn(async () => { named = true; return { suggested: 1, remaining: 0 }; }),
    });
    await show(<ContactOrganizations client={c} />);
    expect(c.suggest).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('from their website');
  });
});
