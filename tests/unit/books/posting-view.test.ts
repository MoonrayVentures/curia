// The Posting view: where each approved row stands, and what posting each waiting row would do. It reads and writes nothing.
import { describe, it, expect, vi } from 'vitest';
import { PostingView } from '../../../src/books/posting/posting-view.js';
import type { PostingRowRecord } from '../../../src/books/batch-store.js';
import { BooksRulesError, parseBooksRules } from '../../../src/books/rules/books-rules.js';
import { QboAuthError } from '../../../src/quickbooks/qbo-connection.js';
import { createSilentLogger } from '../../../src/logger.js';

const RULES = parseBooksRules(`
accounts:
  - { id: chequing-1, qbo_account: Chequing, kind: chequing }
posting:
  balance_sheet_account_types: [Bank]
`);
const DATA: Record<string, unknown[]> = {
  Account: [{ Id: '1', Name: 'Chequing', FullyQualifiedName: 'Chequing', AccountType: 'Bank' }, { Id: '3', Name: 'Software', FullyQualifiedName: 'Software', AccountType: 'Expense' }],
  Class: [], Department: [], TaxCode: [{ Id: '42', Name: 'Out of Scope' }], Vendor: [{ Id: '50', DisplayName: 'Canva' }],
};
const qbo = () => ({ api: vi.fn(async (_m: string, _p: string, params?: Record<string, string>) => {
  const entity = /from (\w+)/.exec(params?.['query'] ?? '')![1]!;
  return { QueryResponse: { [entity]: DATA[entity] } };
}) });

const rec = (id: string, over: Partial<PostingRowRecord> & { row?: Record<string, unknown> } = {}): PostingRowRecord => ({
  batch_id: 'b1', row_id: id, decision: 'approved', result: null, unreconciled: null, attempt: null,
  ...over,
  row: { id, account: 'chequing-1', date: '2026-11-02', amount: '-5.00', description: 'CANVA', category: 'Software', tax_code: 'Out of Scope', flags: [], qbo_status: 'MISSING', ...over.row },
});

function build(rows: PostingRowRecord[], over: { rules?: () => Promise<unknown>; qbo?: unknown } = {}) {
  const readQbo = over.qbo === undefined ? qbo() : over.qbo;
  const logger = createSilentLogger();
  const view = new PostingView({
    batches: { postingRows: async () => rows }, rules: { rules: (over.rules ?? (async () => RULES)) as never },
    qbo: readQbo as never, logger,
  });
  return { view, qbo: readQbo as ReturnType<typeof qbo> | null };
}

describe('PostingView', () => {
  it('says where each row stands: posted with its entry, failed, enter by hand, skipped, or waiting', async () => {
    const { view } = build([
      rec('p', { decision: 'approved', result: { status: 'posted', entity: 'Purchase', qbo_id: '77' } }),
      rec('f', { decision: 'pending', result: { status: 'failed', message: 'Business Validation Error' } }),
      rec('m', { decision: 'pending', result: { status: 'manual', message: 'enter it by hand' } }),
      rec('s', { decision: 'skipped', result: { status: 'skipped', message: 'already in QuickBooks' } }),
      rec('w'),
    ]);
    const out = await view.view();
    expect(out.counts).toEqual({ posted: 1, waiting: 1, checking: 0, manual: 1, failed: 1, skipped: 1 });
    const by = Object.fromEntries(out.rows.map(r => [r.rowId, r]));
    expect(by['p']).toMatchObject({ state: 'posted', entity: 'Purchase', qboId: '77', preview: null });
    expect(by['f']).toMatchObject({ state: 'failed', message: 'Business Validation Error', preview: null });
    expect(by['m']).toMatchObject({ state: 'manual', message: 'enter it by hand' });
    expect(by['s']).toMatchObject({ state: 'skipped', message: 'already in QuickBooks' });
    expect(by['w']).toMatchObject({ state: 'waiting', date: '2026-11-02', description: 'CANVA', amount: '-5.00', account: 'chequing-1' });
  });

  it('shows what each waiting row would do: an entry, enter by hand with the reason, or skipped', async () => {
    const { view } = build([
      rec('ready'),
      rec('hand', { row: { category: 'Chequing' } }),
      rec('booked', { row: { qbo_status: 'already booked' } }),
    ]);
    const out = await view.view();
    expect(out.waiting).toEqual({ ready: 1, needsPerson: 1, skipped: 1 });
    const by = Object.fromEntries(out.rows.map(r => [r.rowId, r.preview]));
    expect(by['ready']).toMatchObject({ outcome: 'ready', entry: { entity: 'Purchase', amount: 5, vendor: 'CANVA', newVendor: false } });
    expect(by['hand']).toMatchObject({ outcome: 'manual', reason: expect.stringContaining('balance-sheet account') });
    expect(by['booked']).toEqual({ outcome: 'skipped', reason: 'already in QuickBooks' });
  });

  it('reads QuickBooks only when a row is waiting and the rules can be used', async () => {
    const none = build([rec('p', { result: { status: 'posted' } })]);
    await none.view.view();
    expect(none.qbo!.api).not.toHaveBeenCalled();
    const noRules = build([rec('w')], { rules: async () => null });
    await noRules.view.view();
    expect(noRules.qbo!.api).not.toHaveBeenCalled();
  });

  it('says so when the rules are empty or do not read, on every waiting row', async () => {
    const empty = await build([rec('w')], { rules: async () => null }).view.view();
    expect(empty.setup).toMatchObject({ rules: 'missing', rulesProblem: expect.stringContaining('Rules tab') });
    expect(empty.rows[0]!.preview).toEqual({ outcome: 'unavailable', reason: expect.stringContaining('Rules tab') });
    const broken = await build([rec('w')], { rules: async () => { throw new BooksRulesError('Unknown section "acounts"'); } }).view.view();
    expect(broken.setup).toMatchObject({ rules: 'invalid', rulesProblem: 'Unknown section "acounts"' });
    expect(broken.rows[0]!.preview).toEqual({ outcome: 'unavailable', reason: 'Unknown section "acounts"' });
  });

  it('says so when QuickBooks is not set up, not connected, or cannot be read, without leaking the cause', async () => {
    const unset = await build([rec('w')], { qbo: null }).view.view();
    expect(unset.setup.quickbooks).toEqual({ connected: false, message: 'QuickBooks is not set up' });
    expect(unset.rows[0]!.preview).toEqual({ outcome: 'unavailable', reason: 'QuickBooks is not set up' });
    const auth = build([rec('w')], { qbo: { api: async () => { throw new QboAuthError('QuickBooks is not set up: enter the app\'s client ID and secret'); } } });
    expect((await auth.view.view()).setup.quickbooks).toEqual({ connected: false, message: expect.stringContaining('not set up') });
    const down = build([rec('w')], { qbo: { api: async () => { throw new Error('connect ECONNREFUSED 10.0.0.1 token=abc'); } } });
    const out = await down.view.view();
    expect(out.setup.quickbooks).toEqual({ connected: false, message: 'QuickBooks could not be read just now' });
    expect(JSON.stringify(out)).not.toContain('ECONNREFUSED');
    expect(out.rows[0]!.preview).toEqual({ outcome: 'unavailable', reason: 'QuickBooks could not be read just now' });
  });

  it('says a row is being checked when an attempt has no clear answer, with why, and never previews or offers it again', async () => {
    const { view, qbo: readQbo } = build([rec('c', { attempt: { status: 'unclear', problem: 'The operation timed out', qbo_id: null, entity: 'Purchase' } })]);
    const out = await view.view();
    expect(out.counts).toMatchObject({ checking: 1, waiting: 0 });
    expect(out.rows[0]).toMatchObject({ state: 'checking', message: 'The operation timed out', preview: null, entity: 'Purchase' });
    expect(readQbo!.api).not.toHaveBeenCalled();
  });

  it('shows an entry recorded as made as posted even before its row has caught up', async () => {
    const out = await build([rec('p', { attempt: { status: 'posted', problem: null, qbo_id: '88', entity: 'Deposit' } })]).view.view();
    expect(out.rows[0]).toMatchObject({ state: 'posted', entity: 'Deposit', qboId: '88' });
    expect(out.counts.posted).toBe(1);
  });

  it('marks a row the owner sent unreconciled', async () => {
    const out = await build([rec('u', { unreconciled: ['amount_differs'], row: { flags: [{ kind: 'amount_differs' }] } })]).view.view();
    expect(out.rows[0]!.sentUnreconciled).toBe(true);
    expect(out.rows[0]!.preview).toMatchObject({ outcome: 'ready', entry: { sentUnreconciled: true } });
  });
});
