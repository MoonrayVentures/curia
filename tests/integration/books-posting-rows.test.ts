// The rows the Posting view lists (real Postgres): the approved and the resulted, newest first, with the owner's edits and
// choice merged in, and nothing handed over by reading them. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import { BatchStore } from '../../src/books/batch-store.js';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;

describeIf('BatchStore.postingRows', () => {
  let pool: pg.Pool;
  let store: BatchStore;
  beforeAll(() => { pool = new pg.Pool({ connectionString: DATABASE_URL }); store = new BatchStore(pool as never); });
  afterAll(async () => { await clean(); await pool.end(); });
  beforeEach(clean);
  async function clean() { await pool.query(`DELETE FROM books_batches WHERE batch_id LIKE 'pppp%'`); }

  async function batch(id: string, createdDaysAgo = 1) {
    await pool.query(`INSERT INTO books_batches (batch_id, created_at) VALUES ($1, now() - ($2 || ' days')::interval)`, [id, String(createdDaysAgo)]);
  }
  async function row(batchId: string, rowId: string, over: { decision?: string; result?: unknown; edits?: unknown; unreconciled?: string[] | null; decidedMinutesAgo?: number; data?: Record<string, unknown> } = {}) {
    await pool.query(
      `INSERT INTO books_batch_rows (batch_id, row_id, data, edits, decision, decided_at, result, unreconciled)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, now() - ($6 || ' minutes')::interval, $7::jsonb, $8)`,
      [batchId, rowId, JSON.stringify({ id: rowId, account: 'a-1', amount: '-5.00', date: '2026-11-02', description: 'X', ...over.data }),
        JSON.stringify(over.edits ?? {}), over.decision ?? 'approved', String(over.decidedMinutesAgo ?? 0),
        over.result === undefined ? null : JSON.stringify(over.result), over.unreconciled ?? null]);
  }

  it('lists approved rows and rows with a result, not pending ones, newest first', async () => {
    await batch('pppp0001');
    await row('pppp0001', 'old', { decidedMinutesAgo: 30, result: { status: 'posted', entity: 'Purchase', qbo_id: '9' } });
    await row('pppp0001', 'waiting', { decidedMinutesAgo: 5 });
    await row('pppp0001', 'failed', { decision: 'pending', decidedMinutesAgo: 10, result: { status: 'failed', message: 'no' } });
    await row('pppp0001', 'pending', { decision: 'pending' });
    const rows = (await store.postingRows()).filter(r => r.batch_id === 'pppp0001');
    expect(rows.map(r => r.row_id)).toEqual(['waiting', 'failed', 'old']);
    expect(rows.find(r => r.row_id === 'old')!.result).toEqual({ status: 'posted', entity: 'Purchase', qbo_id: '9' });
  });

  it('merges the owner\'s edits over the pushed data, and sets unreconciled only from the owner\'s choice', async () => {
    await batch('pppp0002');
    await row('pppp0002', 'e1', { edits: { category: 'Software' }, data: { category: 'Other', unreconciled: ['row_error'] }, unreconciled: ['amount_differs'] });
    await row('pppp0002', 'e2', { data: { unreconciled: ['row_error'] } });
    const [e2, e1] = (await store.postingRows()).filter(r => r.batch_id === 'pppp0002').sort((a, b) => b.row_id.localeCompare(a.row_id));
    expect(e1!.row).toMatchObject({ id: 'e1', category: 'Software', unreconciled: ['amount_differs'] });
    expect(e2!.row['unreconciled']).toBeUndefined();         // a pushed value is dropped
    expect(e2!.unreconciled).toBeNull();
  });

  it('hands nothing over: reading leaves the rows for the poster', async () => {
    await batch('pppp0003');
    await row('pppp0003', 'w');
    await store.postingRows();
    await store.postingRows();
    expect((await pool.query(`SELECT offered_at FROM books_batch_rows WHERE batch_id = 'pppp0003'`)).rows[0].offered_at).toBeNull();
  });

  it('leaves out batches older than 180 days', async () => {
    await batch('pppp0004', 200);
    await row('pppp0004', 'ancient');
    expect((await store.postingRows()).some(r => r.batch_id === 'pppp0004')).toBe(false);
  });
});
