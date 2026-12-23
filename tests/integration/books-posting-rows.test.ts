// The rows the Posting view lists, the claim of rows to post, and the saved attempts (real Postgres). Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import { BatchStore } from '../../src/books/batch-store.js';
import { SendStore, requestIdFor } from '../../src/books/posting/send-store.js';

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

  it('lists an attempt with the row, even when the row has no result yet', async () => {
    await batch('pppp0005');
    await row('pppp0005', 'c');
    const sends = new SendStore(pool as never);
    await sends.begin('pppp0005', 'c', 'Purchase', { a: 1 }, 'realm-1');
    await sends.unclear('pppp0005', 'c', 'timed out');
    const [r] = (await store.postingRows()).filter(x => x.batch_id === 'pppp0005');
    expect(r!.attempt).toEqual({ status: 'unclear', problem: 'timed out', qbo_id: null, entity: 'Purchase' });
    expect(r!.result).toBeNull();
  });

  describe('claimForPosting', () => {
    it('hands out approved rows without a result in date order, at most the limit, merged, and marks them offered', async () => {
      await batch('pppp0010');
      await row('pppp0010', 'b', { data: { date: '2026-11-03' }, edits: { category: 'Software' } });
      await row('pppp0010', 'a', { data: { date: '2026-11-01' }, unreconciled: ['amount_differs'] });
      await row('pppp0010', 'c', { data: { date: '2026-11-05' } });
      await row('pppp0010', 'pending', { decision: 'pending' });
      await row('pppp0010', 'done', { result: { status: 'posted' } });
      const claimed = (await store.claimForPosting(2)).filter(r => r.batch_id === 'pppp0010');
      expect(claimed.map(r => r.row_id)).toEqual(['a', 'b']);
      expect(claimed[0]!.row).toMatchObject({ id: 'a', unreconciled: ['amount_differs'] });
      expect(claimed[1]!.row).toMatchObject({ id: 'b', category: 'Software' });
      const offered = await pool.query(`SELECT row_id FROM books_batch_rows WHERE batch_id = 'pppp0010' AND offered_at IS NOT NULL ORDER BY row_id`);
      expect(offered.rows.map(r => r.row_id)).toEqual(['a', 'b']);
    });

    it('does not hand out a row that has an attempt, whatever its status', async () => {
      await batch('pppp0011');
      await row('pppp0011', 'u');
      await row('pppp0011', 's');
      await row('pppp0011', 'free');
      const sends = new SendStore(pool as never);
      await sends.begin('pppp0011', 'u', 'Purchase', {}, null);
      await sends.unclear('pppp0011', 'u', 'x');
      await sends.begin('pppp0011', 's', 'Deposit', {}, null);
      expect((await store.claimForPosting(10)).filter(r => r.batch_id === 'pppp0011').map(r => r.row_id)).toEqual(['free']);
    });

    it('two claims at once may overlap, but only one attempt can be saved per row, so a row is sent once', async () => {
      await batch('pppp0012');
      for (let i = 0; i < 6; i += 1) await row('pppp0012', `r${i}`);
      const [x, y] = await Promise.all([store.claimForPosting(3), store.claimForPosting(3)]);
      const ids = [...x, ...y].filter(r => r.batch_id === 'pppp0012').map(r => r.row_id);
      expect(ids.length).toBeGreaterThan(0);
      // each call takes its own rows, and a row already given out is offered again only because no attempt exists yet:
      // the attempt (below) is what stops a second send
      const sends = new SendStore(pool as never);
      const began = await Promise.all(ids.map(id => sends.begin('pppp0012', id, 'Purchase', {}, null)));
      expect(began.filter(Boolean).length).toBe(new Set(ids).size);
    });

    it('records a result the way the poster did: posted locks the row, failed sends it back to pending', async () => {
      await batch('pppp0013');
      await row('pppp0013', 'ok');
      await row('pppp0013', 'bad');
      await store.claimForPosting(10);
      await store.recordResults('pppp0013', { ok: { status: 'posted', entity: 'Purchase', qbo_id: '5' }, bad: { status: 'failed', message: 'no' } });
      const rows = await pool.query(`SELECT row_id, decision, result->>'status' AS status FROM books_batch_rows WHERE batch_id = 'pppp0013' ORDER BY row_id`);
      expect(rows.rows).toEqual([{ row_id: 'bad', decision: 'pending', status: 'failed' }, { row_id: 'ok', decision: 'approved', status: 'posted' }]);
    });
  });

  describe('SendStore', () => {
    it('keeps one attempt per row, and says when it already has one', async () => {
      await batch('pppp0020');
      await row('pppp0020', 'a');
      const sends = new SendStore(pool as never);
      expect(await sends.begin('pppp0020', 'a', 'Purchase', { x: 1 }, 'realm-1')).toBe(true);
      expect(await sends.begin('pppp0020', 'a', 'Purchase', { x: 2 }, 'realm-1')).toBe(false);
      expect(await sends.get('pppp0020', 'a')).toMatchObject({ status: 'sending', request_id: 'a', entity: 'Purchase', company_id: 'realm-1', qbo_id: null });
    });

    it('a posted attempt is never removed or made unclear; one that made nothing can be removed', async () => {
      await batch('pppp0021');
      await row('pppp0021', 'p');
      await row('pppp0021', 'n');
      const sends = new SendStore(pool as never);
      await sends.begin('pppp0021', 'p', 'Transfer', {}, null);
      await sends.posted('pppp0021', 'p', '900');
      await sends.unclear('pppp0021', 'p', 'late');
      await sends.remove('pppp0021', 'p');
      expect(await sends.get('pppp0021', 'p')).toMatchObject({ status: 'posted', qbo_id: '900', problem: null });
      await sends.begin('pppp0021', 'n', 'Deposit', {}, null);
      await sends.remove('pppp0021', 'n');
      expect(await sends.get('pppp0021', 'n')).toBeNull();
    });

    it('finds an entry recorded as made whose row has no result', async () => {
      await batch('pppp0022');
      await row('pppp0022', 'gap');
      await row('pppp0022', 'caught', { result: { status: 'posted', qbo_id: '1' } });
      const sends = new SendStore(pool as never);
      for (const id of ['gap', 'caught']) { await sends.begin('pppp0022', id, 'Purchase', {}, null); await sends.posted('pppp0022', id, '77'); }
      expect((await sends.postedWithoutResult()).filter(r => r.batch_id === 'pppp0022')).toEqual([{ batch_id: 'pppp0022', row_id: 'gap', entity: 'Purchase', qbo_id: '77' }]);
    });

    it('goes with its row, and a request id QuickBooks would refuse is replaced', async () => {
      await batch('pppp0023');
      await row('pppp0023', 'row with spaces');
      const sends = new SendStore(pool as never);
      await sends.begin('pppp0023', 'row with spaces', 'Purchase', {}, null);
      expect((await sends.get('pppp0023', 'row with spaces'))!.request_id).toBe(requestIdFor('row with spaces'));
      await pool.query(`DELETE FROM books_batches WHERE batch_id = 'pppp0023'`);
      expect(await sends.get('pppp0023', 'row with spaces')).toBeNull();
    });
  });
});
