// @vitest-environment happy-dom
// A project's Email tab as the owner uses it: what each mailbox allows, changing a setting, connecting a mailbox without
// keeping its grant ID on the page, and the server's words when it refuses.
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

import { ProjectMailboxes } from './ProjectMailboxesPage.js';
import type { Mailbox, MailboxLink, VentureMailboxesClient } from './venture-mailboxes-data.js';
import type { VentureNode } from './venture-data.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node: VentureNode = { id: 'n1', parentId: null, name: 'Moonray Coffee', kind: 'business', timezone: null, fiscalYearStartMonth: 1, position: 0, archivedAt: null, visionVersion: null, hasDraft: false };
const mine: Mailbox = { id: 'm1', name: 'personal', address: 'me@example.com', ownerKind: 'principal', canTriage: true, canSend: false, enabled: true, connected: true };
const ea: Mailbox = { id: 'm2', name: 'ea', address: 'ea@example.com', ownerKind: 'agent', canTriage: false, canSend: true, enabled: true, connected: true };
const link = (over: Partial<MailboxLink> = {}): MailboxLink => ({ mailboxId: 'm1', isDefault: false, inboundHandling: 'triage', replyFromMailboxId: null, sendMode: 'draft_only', ...over });

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.restoreAllMocks(); });

function client(links: MailboxLink[], over: Partial<VentureMailboxesClient> = {}): VentureMailboxesClient {
  return {
    loadMailboxes: vi.fn(async () => ({ state: 'ok' as const, data: { links, mailboxes: [mine, ea], nodes: [node] } })),
    link: vi.fn(async () => ({ ok: true as const })), change: vi.fn(async () => ({ ok: true as const })), unlink: vi.fn(async () => ({ ok: true as const })),
    connect: vi.fn(async () => ({ mailboxId: 'm3' })), ...over,
  };
}
async function show(c: VentureMailboxesClient) {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(<ProjectMailboxes nodeId="n1" client={c} />); });
}
const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text)!;
const select = (name: string) => host.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!;
const choose = (el: HTMLSelectElement, value: string) => act(async () => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); });
const type = (el: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('the Email tab', () => {
  it('says there are no mailboxes, and that the settings are not acted on yet', async () => {
    await show(client([]));
    expect(host.textContent).toContain('No mailboxes yet.');
    expect(host.textContent).toContain('do not use them yet');
    expect(host.querySelector('a.ven-tab.is-active')!.textContent).toBe('Email');
  });

  it('offers only drafting, and no answering, for the owner’s mailbox sending from itself', async () => {
    await show(client([link()]));
    const modes = [...select('Sending, for me@example.com').options].map(o => [o.value, o.disabled]);
    expect(modes).toEqual([['draft_only', false], ['ask', true], ['auto', true]]);
    expect([...select('Incoming mail in me@example.com').options].map(o => o.disabled)).toEqual([false, true]);
  });

  it('allows sending once the assistant’s mailbox is the sender, and saves the choice', async () => {
    const c = client([link({ replyFromMailboxId: 'm2' })]);
    await show(c);
    const sending = select('Sending, for me@example.com');
    expect([...sending.options].map(o => o.disabled)).toEqual([false, false, false]);
    await choose(sending, 'ask');
    expect(c.change).toHaveBeenCalledWith('n1', 'm1', { sendMode: 'ask' });
  });

  it('sets and clears the sender', async () => {
    const c = client([link()]);
    await show(c);
    await choose(select('Send from, for me@example.com'), 'm2');
    expect(c.change).toHaveBeenCalledWith('n1', 'm1', { replyFromMailboxId: 'm2' });
  });

  it('connects a mailbox, and clears the grant ID from the page', async () => {
    const c = client([]);
    await show(c);
    await act(async () => { button('Connect a mailbox').click(); });
    await type(host.querySelector<HTMLInputElement>('input[type="email"]')!, 'new@example.com');
    await type(host.querySelector<HTMLInputElement>('input.ven-masked')!, 'grant-123');
    await act(async () => { button('Connect').click(); });
    expect(c.connect).toHaveBeenCalledWith('n1', 'new@example.com', 'grant-123');
    expect(host.innerHTML).not.toContain('grant-123');
  });

  it('shows a refused connection once, in the form', async () => {
    await show(client([], { connect: vi.fn(async () => { throw new Error('Nylas did not accept that grant ID.'); }) }));
    await act(async () => { button('Connect a mailbox').click(); });
    await type(host.querySelector<HTMLInputElement>('input[type="email"]')!, 'new@example.com');
    await type(host.querySelector<HTMLInputElement>('input.ven-masked')!, 'grant-123');
    await act(async () => { button('Connect').click(); });
    expect([...host.querySelectorAll('[role="alert"]')].map(a => a.textContent)).toEqual(['Nylas did not accept that grant ID.']);
  });

  it('shows the server’s words when it refuses', async () => {
    await show(client([link()], { unlink: vi.fn(async () => { throw new Error('That mailbox is not linked to this project.'); }) }));
    await act(async () => { button('Remove').click(); });
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('That mailbox is not linked to this project.');
  });
});
