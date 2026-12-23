// @vitest-environment happy-dom
// The books Rules tab as the owner uses it: reading the document, saving an edit, a refusal, and undo.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BooksRulesEditor, type RulesClient } from './BooksRulesPage.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });

async function show(client: RulesClient) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<BooksRulesEditor client={client} />); });
}

const box = () => host!.querySelector('textarea') as HTMLTextAreaElement;
const button = (label: string) => [...host!.querySelectorAll('button')].find(b => b.textContent === label) as HTMLButtonElement;
async function type(value: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    set.call(box(), value);
    box().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('the books Rules tab', () => {
  it('shows the saved document and cannot save until it is changed', async () => {
    await show({ load: async () => ({ yaml: 'accounts: []\n' }), save: vi.fn() });
    expect(box().value).toBe('accounts: []\n');
    expect(button('Save rules').disabled).toBe(true);
    expect(button('Undo changes').disabled).toBe(true);
  });

  it('saves an edit and says so', async () => {
    const save = vi.fn(async () => {});
    await show({ load: async () => ({ yaml: '' }), save });
    await type('accounts: []');
    await act(async () => { button('Save rules').click(); });
    expect(save).toHaveBeenCalledWith('accounts: []');
    expect(host!.textContent).toContain('Saved.');
    expect(button('Save rules').disabled).toBe(true);
  });

  it('shows why a document was refused, keeps the edit, and undo brings back the saved text', async () => {
    const save = vi.fn(async () => { throw new Error('Unknown section "acounts": the rules have accounts, posting, month_end'); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await show({ load: async () => ({ yaml: 'accounts: []' }), save });
    await type('acounts: []');
    await act(async () => { button('Save rules').click(); });
    expect(host!.querySelector('[role="alert"]')?.textContent).toContain('Unknown section "acounts"');
    expect(box().value).toBe('acounts: []');
    await act(async () => { button('Undo changes').click(); });
    expect(box().value).toBe('accounts: []');
    expect(host!.querySelector('[role="alert"]')).toBeNull();
  });

  it('says when the rules could not be loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await show({ load: async () => { throw new Error('HTTP 500'); }, save: vi.fn() });
    expect(host!.querySelector('[role="alert"]')?.textContent).toBe('HTTP 500');
  });
});
