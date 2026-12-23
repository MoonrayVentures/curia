// The stored books rules and the specialist's rule proposals (real Postgres). Both use the one books_rules row, so they
// share a file and run one after the other. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import { BooksRulesStore } from '../../src/books/rules/books-rules-store.js';
import { BooksRulesError } from '../../src/books/rules/books-rules.js';
import { BooksProposalError, BooksRuleProposalStore } from '../../src/books/rules/books-rule-proposals.js';
import type { QboLists } from '../../src/expenses/qbo-lists.js';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const CHAT = 'chat-books-1';
const BASE = `accounts:
  - { id: chequing-1, qbo_account: Chequing, kind: chequing }
month_end:
  card_statement_ends: [2026-01-27]
`;
const lists = { lists: async (): Promise<QboLists> => ({
  connected: true, message: null, locations: [{ id: '1', name: 'First Location' }], classes: [{ id: '2', name: 'Web' }], expenseAccounts: [], taxCodes: [], vendors: [],
  paymentAccounts: [{ id: '3', name: 'Chequing', card: false }, { id: '4', name: 'Invented Card (1)', card: true }],
}) };

describeIf('BooksRuleProposalStore', () => {
  let pool: pg.Pool;
  let rules: BooksRulesStore;
  let store: BooksRuleProposalStore;
  beforeAll(() => { pool = new pg.Pool({ connectionString: DATABASE_URL }); rules = new BooksRulesStore(pool as never); store = new BooksRuleProposalStore(pool as never, lists); });
  afterAll(async () => { await clean(); await pool.end(); });
  beforeEach(async () => { await clean(); await rules.put(BASE); });
  async function clean() {
    await pool.query('DELETE FROM books_rule_proposals');
    await pool.query('DELETE FROM books_rules');
    await pool.query(`DELETE FROM books_batches WHERE batch_id LIKE 'bbbb%'`);
  }
  const add = (date: string) => ({ op: 'add', path: ['month_end', 'card_statement_ends'], value: date });

  it('records a proposal with what was there, and changes no rule', async () => {
    const p = await store.propose(CHAT, [add('2026-02-27'), { op: 'set', path: ['posting', 'memo'], value: 'Bank – Row {id}' }]);
    expect(p.changes).toEqual([
      { op: 'add', path: ['month_end', 'card_statement_ends'], value: '2026-02-27', was: ['2026-01-27'] },
      { op: 'set', path: ['posting', 'memo'], value: 'Bank – Row {id}', was: null },
    ]);
    expect((await rules.get()).yaml).toBe(BASE);
    expect((await store.pending(CHAT))?.id).toBe(p.id);
    expect(await store.pending('another-chat')).toBeNull();
  });

  it('replaces the proposal still waiting in the chat', async () => {
    const first = await store.propose(CHAT, [add('2026-02-27')]);
    const second = await store.propose(CHAT, [add('2026-03-27')]);
    expect((await store.pending(CHAT))?.id).toBe(second.id);
    await expect(store.apply(first.id, CHAT)).rejects.toMatchObject({ kind: 'conflict' });
  });

  it('refuses a proposal that would break the rules, one that changes nothing, and a bad shape, recording nothing', async () => {
    await expect(store.propose(CHAT, [{ op: 'set', path: ['posting', 'memo'], value: 'no marker' }])).rejects.toThrow(/That would make the rules invalid/);
    await expect(store.propose(CHAT, [add('2026-01-27')])).rejects.toThrow(/nothing to change/);
    await expect(store.propose(CHAT, [add('2026-02-27'), add('2026-02-27')])).rejects.toThrow(/appears twice/);
    await expect(store.propose(CHAT, [])).rejects.toBeInstanceOf(BooksProposalError);
    await expect(store.propose(CHAT, [{ op: 'nope', path: ['posting'] }])).rejects.toThrow(/set, add or remove/);
    expect(await store.pending(CHAT)).toBeNull();
  });

  it('applies every change when the owner approves, once, and only in its own chat', async () => {
    const p = await store.propose(CHAT, [add('2026-02-27'), { op: 'add', path: ['accounts'], value: { id: 'card-9', qbo_account: 'Invented Card (1)', kind: 'card' } }]);
    await expect(store.apply(p.id, 'another-chat')).rejects.toMatchObject({ kind: 'conflict' });
    expect(await store.apply(p.id, CHAT)).toEqual({ changes: 2 });
    const saved = (await rules.rules())!;
    expect(saved.month_end.card_statement_ends).toEqual(['2026-01-27', '2026-02-27']);
    expect(saved.accounts.map(a => a.id)).toEqual(['chequing-1', 'card-9']);
    expect(await store.pending(CHAT)).toBeNull();
    await expect(store.apply(p.id, CHAT)).rejects.toMatchObject({ kind: 'conflict' });
  });

  it('applies nothing when a rule it names was changed meanwhile', async () => {
    const p = await store.propose(CHAT, [add('2026-02-27'), { op: 'set', path: ['posting', 'memo'], value: 'Bank – Row {id}' }]);
    const edited = BASE.replace('[2026-01-27]', '[2026-01-27, 2026-02-10]');
    await rules.put(edited);
    await expect(store.apply(p.id, CHAT)).rejects.toThrow(/has changed since this was proposed, so nothing was applied/);
    expect((await rules.get()).yaml).toBe(edited);
    expect((await store.pending(CHAT))?.id).toBe(p.id);
  });

  it('discards a proposal', async () => {
    const p = await store.propose(CHAT, [add('2026-02-27')]);
    await store.discard(p.id, CHAT);
    expect(await store.pending(CHAT)).toBeNull();
    await expect(store.discard(p.id, CHAT)).rejects.toMatchObject({ kind: 'conflict' });
    expect((await rules.get()).yaml).toBe(BASE);
  });

  it('reads the rules with QuickBooks\' names and the accounts in recent batches that no rule covers', async () => {
    await pool.query(`INSERT INTO books_batches (batch_id) VALUES ('bbbb0001')`);
    const row = (id: string, account: string, description: string) =>
      pool.query(`INSERT INTO books_batch_rows (batch_id, row_id, data) VALUES ('bbbb0001', $1, $2::jsonb)`, [id, JSON.stringify({ id, account, description, amount: '-1.00', date: '2026-11-02' })]);
    await row('r1', 'chequing-1', 'COFFEE');
    await row('r2', 'card-777', 'FIRST LINE');
    await row('r3', 'card-777', 'SECOND LINE');
    await row('r4', 'month-end', 'JOURNAL');
    const read = await store.read();
    expect(read.document).toEqual({ accounts: [{ id: 'chequing-1', qbo_account: 'Chequing', kind: 'chequing' }], month_end: { card_statement_ends: ['2026-01-27'] } });
    expect(read.unmapped).toEqual([{ account: 'card-777', rows: 2, example: 'FIRST LINE' }]);
    expect(read.quickbooks).toEqual({ connected: true, message: null, bankAndCardAccounts: ['Chequing', 'Invented Card (1)'], locations: ['First Location'], classes: ['Web'] });
  });

  it('says when the stored rules do not read, instead of failing', async () => {
    await pool.query(`UPDATE books_rules SET yaml = 'accounts: [unclosed'`);
    const read = await store.read();
    expect(read.problem).toMatch(/not valid YAML/);
    expect(read.document).toEqual({});
    await expect(store.propose(CHAT, [add('2026-02-27')])).rejects.toThrow(/not valid YAML/);
  });
});

describeIf('BooksRulesStore', () => {
  let pool: pg.Pool;
  let store: BooksRulesStore;
  beforeAll(() => { pool = new pg.Pool({ connectionString: DATABASE_URL }); store = new BooksRulesStore(pool as never); });
  afterAll(async () => { await pool.query('DELETE FROM books_rules'); await pool.end(); });
  beforeEach(async () => { await pool.query('DELETE FROM books_rules'); });

  it('has nothing saved at first', async () => {
    expect(await store.get()).toEqual({ yaml: '', updatedAt: null });
    expect(await store.rules()).toBeNull();
  });

  it('saves a document as written, keeps one row, and reads it back checked', async () => {
    const first = 'accounts:\n  - { id: a-1, qbo_account: Chequing, kind: chequing }\n';
    await store.put(first);
    const second = `${first}# a comment the owner wrote\n`;
    const saved = await store.put(second);
    expect((await store.get()).yaml).toBe(second);
    expect((await store.get()).updatedAt).toBe(saved.updatedAt);
    expect((await pool.query('SELECT count(*)::int AS n FROM books_rules')).rows[0].n).toBe(1);
    expect((await store.rules())?.accounts).toEqual([{ id: 'a-1', qbo_account: 'Chequing', kind: 'chequing' }]);
  });

  it('saves nothing when the document is refused, and keeps what was there', async () => {
    await store.put('accounts: []\n');
    await expect(store.put('acounts: []')).rejects.toBeInstanceOf(BooksRulesError);
    await expect(store.put(42)).rejects.toThrow(/yaml must be text/);
    expect((await store.get()).yaml).toBe('accounts: []\n');
  });
});
