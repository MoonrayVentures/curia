// @vitest-environment happy-dom
// Suggested to-dos: each can be added to a project or dismissed, and each mailbox has its own switch.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('./ProjectsShell.js', () => ({
  ProjectsShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ProjectsGate: () => null,
}));

import { SuggestedTodos } from './SuggestedTodosPage.js';
import type { SuggestionsClient } from './suggestions-data.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('Suggested to-dos', () => {
  it('adds, dismisses and switches a mailbox', async () => {
    const client = {
      load: vi.fn(async () => ({
        state: 'ok' as const,
        data: {
          suggestions: [{ number: 7, mailbox: 'ea@example.com', projectId: null, title: 'Sign the form', reason: 'Asked.', dueOn: null, fromAddress: 'a@example.com', subject: 'Form' }],
          mailboxes: [{ id: 'm1', name: 'ea', address: 'ea@example.com', ownerKind: 'agent' as const, suggestTodos: false, problem: null }],
          nodes: [],
        },
      })),
      add: vi.fn(async () => ({ ok: true as const })),
      dismiss: vi.fn(async () => ({ ok: true as const })),
      setMailbox: vi.fn(async () => ({ ok: true as const })),
    } satisfies SuggestionsClient;
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => { root.render(<SuggestedTodos client={client} />); });
    const button = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent === name)!;
    await act(async () => { button('Add').click(); });
    expect(client.add).toHaveBeenCalledWith(7, { projectId: null, title: 'Sign the form', dueOn: null });
    await act(async () => { button('Dismiss').click(); });
    expect(client.dismiss).toHaveBeenCalledWith(7);
    await act(async () => { host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click(); });
    expect(client.setMailbox).toHaveBeenCalledWith('m1', true);
  });
});
