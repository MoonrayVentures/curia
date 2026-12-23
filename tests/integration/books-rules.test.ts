// The stored books rules (real Postgres): saved only when they pass the checks, one row, read back as written.
// Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import { BooksRulesStore } from '../../src/books/rules/books-rules-store.js';
import { BooksRulesError } from '../../src/books/rules/books-rules.js';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;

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
