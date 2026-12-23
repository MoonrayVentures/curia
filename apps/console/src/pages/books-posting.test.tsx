// @vitest-environment happy-dom
// The Posting tab as the owner uses it: what each row says, the filters, the download, and the setup problems.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PostingView } from './BooksPostingPage.js';
import { detailText, entryText, runText, toCsv, visible, type PostRun, type PostingData, type PostingRow } from './books-posting.js';
import type { PostingClient } from './BooksPostingPage.js';

vi.mock('@tanstack/react-router', () => ({ Link: ({ to, children }: { to: string; children: unknown }) => <a href={to}>{children as never}</a> }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const entry = { entity: 'Purchase' as const, date: '2026-11-02', amount: 1234.5, account: 'Chequing', category: 'Software', vendor: 'Canva', newVendor: true, location: null, klass: null, taxCode: null, memo: 'm', sentUnreconciled: false };
const base = { batchId: 'b1', date: '2026-11-02', description: 'CANVA', amount: '-5.00', account: 'chequing-1', entity: null, qboId: null, message: null, sentUnreconciled: false, preview: null };
const rows: PostingRow[] = [
  { ...base, rowId: 'p', state: 'posted', entity: 'Purchase', qboId: '77' },
  { ...base, rowId: 'w', state: 'waiting', preview: { outcome: 'ready', entry } },
  { ...base, rowId: 'h', state: 'waiting', preview: { outcome: 'manual', reason: 'no category' } },
  { ...base, rowId: 'f', state: 'failed', message: 'Business Validation Error' },
];
const data = (over: Partial<PostingData> = {}): PostingData => ({
  setup: { rules: 'ok', rulesProblem: null, quickbooks: { connected: true, message: null } },
  counts: { posted: 1, waiting: 2, checking: 0, manual: 0, failed: 1, skipped: 0 }, waiting: { ready: 1, needsPerson: 1, skipped: 0 }, rows, ...over,
});

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });
const noRun: PostRun = { posted: 0, failed: 0, manual: 0, skipped: 0, unclear: 0, more: false, stopped: null };
async function show(load: () => Promise<PostingData>, extra: Partial<PostingClient> = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const client: PostingClient = { load, post: vi.fn(async () => noRun), check: vi.fn(async () => ({ outcome: 'posted' as const })), drop: vi.fn(async () => {}), ...extra };
  await act(async () => { root!.render(<PostingView client={client} />); });
  return client;
}
const button = (label: string) => [...host!.querySelectorAll('button')].find(b => b.textContent === label) as HTMLButtonElement;
const cells = () => [...host!.querySelectorAll('tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent));

describe('the Posting tab', () => {
  it('says posting is never automatic, and shows each row with its state and what it would do or did', async () => {
    await show(async () => data());
    expect(host!.querySelector('[role="note"]')!.textContent).toContain('Nothing is posted until you press it');
    expect(cells()).toEqual([
      ['2026-11-02', 'CANVA', '-5.00', 'Posted', 'Purchase 77 in QuickBooks'],
      ['2026-11-02', 'CANVA', '-5.00', 'Waiting', 'Would create a Purchase of 1,234.50 paid from Chequing, booked to Software, vendor Canva (new)'],
      ['2026-11-02', 'CANVA', '-5.00', 'Waiting', 'no category'],
      ['2026-11-02', 'CANVA', '-5.00', 'Failed', 'Business Validation Error'],
    ]);
    expect(host!.querySelector('[aria-label="Counts"]')!.textContent).toBe('1 posted · 2 waiting (1 ready, 1 need you, 0 already in QuickBooks) · 0 to enter by hand · 1 failed · 0 skipped');
  });

  it('filters to posted or not posted', async () => {
    await show(async () => data());
    await act(async () => { button('Posted').click(); });
    expect(cells().map(c => c[3])).toEqual(['Posted']);
    await act(async () => { button('Not posted').click(); });
    expect(cells().map(c => c[3])).toEqual(['Waiting', 'Waiting', 'Failed']);
    expect(button('Not posted').getAttribute('aria-pressed')).toBe('true');
  });

  it('says what is wrong with the rules or QuickBooks, with a way to the Rules tab', async () => {
    await show(async () => data({ setup: { rules: 'invalid', rulesProblem: 'Unknown section "acounts"', quickbooks: { connected: true, message: null } } }));
    expect(host!.querySelector('[role="alert"]')!.textContent).toContain('Unknown section "acounts"');
    expect(host!.querySelector('a')!.getAttribute('href')).toBe('/books/rules');
    act(() => root!.unmount());
    host!.remove();
    await show(async () => data({ setup: { rules: 'ok', rulesProblem: null, quickbooks: { connected: false, message: 'QuickBooks could not be read just now' } } }));
    expect(host!.querySelector('[role="alert"]')!.textContent).toBe('QuickBooks could not be read just now');
  });

  it('says when there is nothing, and when it could not load', async () => {
    await show(async () => data({ rows: [], counts: { posted: 0, waiting: 0, checking: 0, manual: 0, failed: 0, skipped: 0 }, waiting: { ready: 0, needsPerson: 0, skipped: 0 } }));
    expect(host!.textContent).toContain('Nothing to show here.');
    expect(button('Download list').disabled).toBe(true);
    act(() => root!.unmount());
    host!.remove();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await show(async () => { throw new Error('HTTP 500'); });
    expect(host!.querySelector('[role="alert"]')!.textContent).toBe('HTTP 500');
  });
});

describe('the Post button', () => {
  it('says how many it will post, and asks before it posts anything', async () => {
    const client = await show(async () => data());
    expect(button('Post 1 ready row').disabled).toBe(false);
    await act(async () => { button('Post 1 ready row').click(); });
    expect(client.post).not.toHaveBeenCalled();                    // one press only asks
    expect(host!.querySelector('[role="alertdialog"]')!.textContent).toContain('This creates up to 1 entry in your QuickBooks');
    await act(async () => { button('Cancel').click(); });
    expect(host!.querySelector('[role="alertdialog"]')).toBeNull();
    expect(client.post).not.toHaveBeenCalled();
  });

  it('posts after the confirmation, says what happened, and reads the list again', async () => {
    const load = vi.fn(async () => data());
    const client = await show(load, { post: vi.fn(async () => ({ ...noRun, posted: 1, manual: 1, more: true })) });
    await act(async () => { button('Post 1 ready row').click(); });
    await act(async () => { button('Post now').click(); });
    expect(client.post).toHaveBeenCalledOnce();
    expect(host!.querySelector('[role="status"]')!.textContent).toBe('Posted 1 · 1 to enter by hand. More are waiting: press Post again.');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('says when it cannot post, reads the list again, and posts nothing more', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const load = vi.fn(async () => data());
    await show(load, { post: vi.fn(async () => { throw new Error('A posting run is already in progress'); }) });
    await act(async () => { button('Post 1 ready row').click(); });
    await act(async () => { button('Post now').click(); });
    expect(host!.querySelector('[role="alert"]')!.textContent).toBe('A posting run is already in progress');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('is off when nothing is ready, and when the rules or QuickBooks cannot be used', async () => {
    await show(async () => data({ waiting: { ready: 0, needsPerson: 2, skipped: 0 } }));
    expect(button('Post approved rows').disabled).toBe(true);
    act(() => root!.unmount());
    host!.remove();
    await show(async () => data({ setup: { rules: 'invalid', rulesProblem: 'x', quickbooks: { connected: true, message: null } } }));
    expect(button('Post approved rows').disabled).toBe(true);
  });

  it('says how many of the ready rows one press posts', async () => {
    await show(async () => data({ waiting: { ready: 60, needsPerson: 0, skipped: 0 } }));
    expect(button('Post 25 of 60 ready rows')).toBeDefined();
  });
});

describe('a row whose answer from QuickBooks was not clear', () => {
  const unclear: PostingRow = { ...base, rowId: 'u', state: 'checking', message: 'The operation timed out' };
  const withUnclear = () => data({ rows: [unclear], counts: { posted: 0, waiting: 0, checking: 1, manual: 0, failed: 0, skipped: 0 }, waiting: { ready: 0, needsPerson: 0, skipped: 0 } });

  it('says it may be in QuickBooks, and counts it', async () => {
    await show(async () => withUnclear());
    expect(cells()[0]).toEqual(['2026-11-02', 'CANVA', '-5.00', 'Checking with QuickBooks', expect.stringContaining('It may be in QuickBooks: check there before anything is posted again.')]);
    expect(host!.querySelector('[aria-label="Counts"]')!.textContent).toContain('1 to check');
  });

  it('Check asks QuickBooks and says what it found; Drop frees the row, and both read the list again', async () => {
    const load = vi.fn(async () => withUnclear());
    const client = await show(load, { check: vi.fn(async () => ({ outcome: 'not_found' as const })) });
    await act(async () => { button('Check QuickBooks').click(); });
    expect(client.check).toHaveBeenCalledWith('b1', 'u');
    expect(host!.textContent).toContain('Not found in QuickBooks. Look there too before dropping it.');
    await act(async () => { button('Drop attempt').click(); });
    expect(client.drop).toHaveBeenCalledWith('b1', 'u');
    expect(host!.textContent).toContain('Dropped. The row is waiting again.');
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('says when it is in QuickBooks', async () => {
    await show(async () => withUnclear());
    await act(async () => { button('Check QuickBooks').click(); });
    expect(host!.textContent).toContain('It is in QuickBooks, and is now recorded here.');
  });
});

describe('what a press of Post did, in a line', () => {
  it('names each thing that happened, and why a run stopped', () => {
    expect(runText({ ...noRun, posted: 3 })).toBe('Posted 3.');
    expect(runText({ posted: 2, failed: 1, manual: 1, skipped: 1, unclear: 1, more: false, stopped: null }))
      .toBe('Posted 2 · 1 refused by QuickBooks · 1 to enter by hand · 1 already in QuickBooks · 1 with no clear answer (check them).');
    expect(runText({ ...noRun, posted: 1, stopped: 'QuickBooks rejected the access token' })).toBe('Posted 1. Stopped early: QuickBooks rejected the access token. The rows not reached are still waiting.');
  });
});

describe('the lines and the download', () => {
  it('describes an entry, a transfer and a skipped row in words', () => {
    expect(entryText({ ...entry, newVendor: false, sentUnreconciled: true })).toBe('Would create a Purchase of 1,234.50 paid from Chequing, booked to Software, vendor Canva · sent unreconciled');
    expect(entryText({ ...entry, entity: 'Transfer', vendor: null, category: 'Card' })).toBe('Would create a Transfer of 1,234.50 from Chequing to Card');
    expect(detailText({ ...base, rowId: 's', state: 'waiting', preview: { outcome: 'skipped', reason: 'already in QuickBooks' } })).toBe('already in QuickBooks');
    expect(detailText({ ...base, rowId: 'x', state: 'waiting' })).toBe('Waiting to be posted to QuickBooks');
  });

  it('filters without changing the order', () => {
    expect(visible(rows, 'all')).toHaveLength(4);
    expect(visible(rows, 'posted').map(r => r.rowId)).toEqual(['p']);
    expect(visible(rows, 'not_posted').map(r => r.rowId)).toEqual(['w', 'h', 'f']);
  });

  it('writes a CSV that quotes what needs it and cannot be read by a spreadsheet as a formula', () => {
    const evil: PostingRow = { ...base, rowId: 'e', state: 'failed', description: '=HYPERLINK("http://x","y"), more', message: '@cmd' };
    const csv = toCsv([evil, rows[0]!]);
    expect(csv.split('\r\n')[0]).toBe('Date,Description,Amount,Account,State,Details');
    expect(csv.split('\r\n')[1]).toBe(`2026-11-02,"'=HYPERLINK(""http://x"",""y""), more",-5.00,chequing-1,Failed,'@cmd`);
    expect(csv.split('\r\n')[2]).toBe('2026-11-02,CANVA,-5.00,chequing-1,Posted,Purchase 77 in QuickBooks');
    expect(csv.endsWith('\r\n')).toBe(true);
  });
});
