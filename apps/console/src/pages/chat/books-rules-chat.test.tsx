// @vitest-environment happy-dom
// The assistant beside the books rules, used as a person uses it: asking for changes, reading the card, approving.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BooksRuleProposalCard, changeText } from './BooksRuleProposalCard.js';
import { BooksRulesChat, BOOKS_RULES_REQUEST } from './BooksChat.js';
import type { BooksRuleProposal } from './books-rule-proposal-client.js';
import { BooksRulesEditor } from '../BooksRulesPage.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const chat = vi.hoisted(() => ({
  send: vi.fn(async () => {}),
  look: vi.fn(async (): Promise<unknown> => null), apply: vi.fn(async () => ({ changes: 3 })), discard: vi.fn(async () => {}),
}));
vi.mock('./useChatSession.js', () => ({
  useChatSession: () => ({ messages: [], sending: false, work: null, hasMore: false, loadingHistory: false, send: chat.send, loadMore: async () => {}, conversationId: 'chat-1', ready: true, ensureConversationId: () => 'chat-1' }),
}));
vi.mock('./books-rule-proposal-client.js', async original => ({
  ...(await original<typeof import('./books-rule-proposal-client.js')>()),
  booksRuleProposalClient: { pending: chat.look, apply: chat.apply, discard: chat.discard },
}));

const proposal: BooksRuleProposal = { id: 'p', expiresAt: '', changes: [
  { op: 'add', path: ['month_end', 'card_statement_ends'], value: '2026-12-27', was: ['2026-11-27'] },
  { op: 'add', path: ['accounts'], value: { id: 'card-9', qbo_account: '<i>Card</i>', kind: 'card' }, was: [] },
  { op: 'set', path: ['posting', 'memo'], value: 'Bank – Row {id}', was: 'Old – Row {id}' },
  { op: 'remove', path: ['month_end', 'phone_regex'], value: null, was: 'BELL' },
] };

let root: Root | null = null;
beforeEach(() => { vi.clearAllMocks(); chat.look.mockImplementation(async () => null); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });
async function show(element: ReactElement) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(element); });
  const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text)!;
  const click = (text: string) => act(async () => { button(text).click(); });
  const say = (text: string) => act(async () => {
    const box = host.querySelector('textarea[aria-label="Message"]') as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  return { host, button, click, say };
}
const nothing = () => {};

describe('BooksRuleProposalCard', () => {
  it('says what each change does, in words, as text', async () => {
    const { host } = await show(<BooksRuleProposalCard proposal={proposal} outcome={null} error={null} busy={false} onApply={nothing} onDiscard={nothing} onDismiss={nothing} />);
    expect(host.querySelector('i')).toBeNull();
    expect([...host.querySelectorAll('li')].map(li => li.textContent)).toEqual([
      'Add “2026-12-27” to month_end › card_statement_ends',
      'Add id: card-9, qbo_account: <i>Card</i>, kind: card to accounts',
      'Set posting › memo to “Bank – Row {id}” (was “Old – Row {id}”)',
      'Remove month_end › phone_regex (now “BELL”)',
    ]);
  });

  it('describes removing a list entry', () => {
    expect(changeText({ op: 'remove', path: ['accounts'], value: { id: 'a' }, was: [] })).toEqual({ verb: 'Remove', text: 'id: a from accounts' });
  });

  it('shows the outcome or the error once there is no proposal, and nothing otherwise', async () => {
    const { host, click } = await show(<BooksRuleProposalCard proposal={null} outcome="Saved 3 changes to the rules." error={null} busy={false} onApply={nothing} onDiscard={nothing} onDismiss={nothing} />);
    expect(host.textContent).toContain('Saved 3 changes to the rules.');
    await click('Close');
    await act(async () => { root!.render(<BooksRuleProposalCard proposal={null} outcome={null} error={null} busy={false} onApply={nothing} onDiscard={nothing} onDismiss={nothing} />); });
    expect(host.textContent).toBe('');
  });
});

describe('BooksRulesChat', () => {
  it('asks for changes from a button', async () => {
    const { click } = await show(<BooksRulesChat blocked={null} onApplied={nothing} onClose={nothing} />);
    await click('Suggest changes to the rules');
    expect(chat.send).toHaveBeenCalledWith(BOOKS_RULES_REQUEST);
  });

  it('applies the waiting proposal on Apply, tells the page, and says what happened', async () => {
    chat.look.mockImplementation(async () => proposal);
    const onApplied = vi.fn();
    const { host, click } = await show(<BooksRulesChat blocked={null} onApplied={onApplied} onClose={nothing} />);
    await click('Apply');
    expect(chat.apply).toHaveBeenCalledWith('p', 'chat-1');
    expect(onApplied).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('Saved 3 changes to the rules.');
  });

  it('discards on Discard, and changes nothing', async () => {
    chat.look.mockImplementation(async () => proposal);
    const { host, click } = await show(<BooksRulesChat blocked={null} onApplied={nothing} onClose={nothing} />);
    await click('Discard');
    expect(chat.discard).toHaveBeenCalledWith('p', 'chat-1');
    expect(chat.apply).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Discarded. No rule changed.');
  });

  it('takes "yes" as approval, and anything else as a message', async () => {
    chat.look.mockImplementation(async () => proposal);
    const { say } = await show(<BooksRulesChat blocked={null} onApplied={nothing} onClose={nothing} />);
    await say('why that date?');
    expect(chat.send).toHaveBeenCalledWith('why that date?');
    expect(chat.apply).not.toHaveBeenCalled();
    await say('yes');
    expect(chat.apply).toHaveBeenCalledOnce();
  });

  it('does not apply over unsaved edits, by button or by "yes"', async () => {
    chat.look.mockImplementation(async () => proposal);
    const { host, button, say } = await show(<BooksRulesChat blocked="Save or undo your edits to the rules first." onApplied={nothing} onClose={nothing} />);
    expect(button('Apply').disabled).toBe(true);
    expect(host.textContent).toContain('Save or undo your edits');
    await say('yes');
    expect(chat.apply).not.toHaveBeenCalled();
    expect(chat.send).toHaveBeenCalledWith('yes');
  });
});

describe('BooksRulesEditor beside the assistant', () => {
  it('reads the rules again when they change elsewhere, and says when there are unsaved edits', async () => {
    let text = 'accounts: []\n';
    const client = { load: vi.fn(async () => ({ yaml: text })), save: vi.fn(async () => {}) };
    const onDirty = vi.fn();
    const { host } = await show(<BooksRulesEditor client={client} version={0} onDirty={onDirty} />);
    expect(onDirty).toHaveBeenLastCalledWith(false);
    text = 'accounts:\n  - { id: a, qbo_account: A, kind: card }\n';
    await act(async () => { root!.render(<BooksRulesEditor client={client} version={1} onDirty={onDirty} />); });
    expect(host.querySelector('textarea')!.value).toBe(text);
    await act(async () => {
      const box = host.querySelector('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'accounts:\n');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onDirty).toHaveBeenLastCalledWith(true);
  });
});

describe('books rule proposal client', () => {
  it('asks for the chat\'s proposal and answers it', async () => {
    const real = await vi.importActual<typeof import('./books-rule-proposal-client.js')>('./books-rule-proposal-client.js');
    const seen: string[] = [];
    const client = real.createBooksRuleProposalClient(async (path, init) => { seen.push(`${init?.method ?? 'GET'} ${path} ${String(init?.body ?? '')}`.trim()); return new Response('{"proposal":null}'); });
    expect(await client.pending('c 1')).toBeNull();
    await client.apply('p', 'c 1');
    expect(seen).toEqual(['GET /api/books/rule-proposals?conversationId=c%201', 'POST /api/books/rule-proposals/p/apply {"conversationId":"c 1"}']);
  });
});
