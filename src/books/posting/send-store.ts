// send-store.ts — the saved attempts to post a row to QuickBooks (books_row_sends, ADR-109). One per row. An attempt is
// written before QuickBooks is called and is only ever removed when nothing was made, so what is here is the record of what
// Curia may have created.

import { createHash } from 'node:crypto';
import type { DbPool } from '../../db/connection.js';

export type SendStatus = 'sending' | 'unclear' | 'posted';
export type SendEntity = 'Purchase' | 'Deposit' | 'Transfer';

export interface SendRecord {
  batch_id: string;
  row_id: string;
  request_id: string;
  entity: SendEntity;
  status: SendStatus;
  company_id: string | null;
  qbo_id: string | null;
  problem: string | null;
  attempted_at: Date;
}

const SAFE_ID = /^[\w.-]{1,50}$/;

/**
 * QuickBooks' guard against making an entry twice. It is the row's own id, as the Python poster used, so every attempt for
 * a row carries the same one; an id QuickBooks would refuse is replaced by one made from it.
 */
export function requestIdFor(rowId: string): string {
  return SAFE_ID.test(rowId) ? rowId : `r-${createHash('sha256').update(rowId).digest('hex').slice(0, 40)}`;
}

const COLUMNS = 'batch_id, row_id, request_id, entity, status, company_id, qbo_id, problem, attempted_at';

export class SendStore {
  constructor(private readonly pool: Pick<DbPool, 'query'>) {}

  /** Saves the attempt. False when this row already has one: it is then not sent again by this call. */
  async begin(batchId: string, rowId: string, entity: SendEntity, payload: unknown, company: string | null): Promise<boolean> {
    const done = await this.pool.query(
      `INSERT INTO books_row_sends (batch_id, row_id, request_id, entity, payload, company_id) VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       ON CONFLICT DO NOTHING`, [batchId, rowId, requestIdFor(rowId), entity, JSON.stringify(payload), company]);
    return (done.rowCount ?? 0) > 0;
  }

  async get(batchId: string, rowId: string): Promise<SendRecord | null> {
    const { rows } = await this.pool.query<SendRecord>(`SELECT ${COLUMNS} FROM books_row_sends WHERE batch_id = $1 AND row_id = $2`, [batchId, rowId]);
    return rows[0] ?? null;
  }

  /** QuickBooks answered with the entry. */
  async posted(batchId: string, rowId: string, qboId: string): Promise<void> {
    await this.pool.query(
      `UPDATE books_row_sends SET status = 'posted', qbo_id = $3, problem = NULL, checked_at = now() WHERE batch_id = $1 AND row_id = $2`, [batchId, rowId, qboId]);
  }

  /** No usable answer: the entry may or may not be in QuickBooks. Kept until it is checked there. */
  async unclear(batchId: string, rowId: string, problem: string): Promise<void> {
    await this.pool.query(
      `UPDATE books_row_sends SET status = 'unclear', problem = $3, checked_at = now() WHERE batch_id = $1 AND row_id = $2 AND status <> 'posted'`,
      [batchId, rowId, problem.slice(0, 500)]);
  }

  /** Entries recorded as made whose row has no result: the crash fell between the two. */
  async postedWithoutResult(): Promise<Array<{ batch_id: string; row_id: string; entity: SendEntity; qbo_id: string | null }>> {
    const { rows } = await this.pool.query<{ batch_id: string; row_id: string; entity: SendEntity; qbo_id: string | null }>(
      `SELECT s.batch_id, s.row_id, s.entity, s.qbo_id FROM books_row_sends s
         JOIN books_batch_rows r ON r.batch_id = s.batch_id AND r.row_id = s.row_id
        WHERE s.status = 'posted' AND r.result IS NULL`);
    return rows;
  }

  /** Removes an attempt that made nothing. A posted one is never removed. */
  async remove(batchId: string, rowId: string): Promise<void> {
    await this.pool.query(`DELETE FROM books_row_sends WHERE batch_id = $1 AND row_id = $2 AND status <> 'posted'`, [batchId, rowId]);
  }
}
