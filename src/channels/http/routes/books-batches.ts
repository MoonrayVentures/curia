// books-batches.ts — the weekly books batch: pushed by the books agent, reviewed and approved by the owner, pulled back
// by the agent for posting to QuickBooks, with the results recorded per row.
//
//   POST  /books/batches                          — books token: store (or refresh) a batch
//   GET   /books/batches/approved                 — books token: RETIRED (ADR-109): always no rows; Curia posts approved rows itself
//   POST  /books/batches/:id/results              — books token: RETIRED: 410, records nothing
//   GET   /api/books/batches                      — signed-in owner: the batches
//   GET   /api/books/batches/:id                  — signed-in owner: one batch with its rows
//   PATCH /api/books/batches/:id/rows/:rowId      — signed-in owner: edit category, tax code, location, class, payee
//   POST  /api/books/batches/:id/decide           — signed-in owner: approve, skip or undo rows
//   POST  /api/books/batches/:id/send-unreconciled — signed-in owner: send flagged rows to QuickBooks unreconciled (ADR-101)
//
// Row descriptions come from bank files and are untrusted: they are only ever returned as JSON and shown as text.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import { BatchError, validatePush, type BatchStore, type Decision } from '../../../books/batch-store.js';
import type { BooksToken } from '../../../quickbooks/books-token.js';
import type { ExpenseQboLists } from '../../../expenses/qbo-lists.js';
import { booksAuth } from '../books-auth.js';
import { assertSecret, type SessionStore } from '../session-auth.js';

export interface BooksBatchRouteOptions {
  logger: Logger;
  batchStore: BatchStore;
  booksToken: BooksToken;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
  /** The live QuickBooks lists: a row is sent unreconciled only to an account that is in them. */
  qboLists?: Pick<ExpenseQboLists, 'lists'>;
}

const BATCH_ID = /^[0-9a-f]{8,64}$/;
const MAX_BODY = 2 * 1024 * 1024 + 16 * 1024;

export async function booksBatchRoutes(app: FastifyInstance, options: BooksBatchRouteOptions): Promise<void> {
  const { logger, batchStore, booksToken, webAppBootstrapSecret, sessions, qboLists } = options;
  const RATE = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
  const BIG = { bodyLimit: MAX_BODY, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  const authorised = booksAuth(booksToken, logger);

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof BatchError) {
      const status = err.kind === 'not_found' ? 404 : err.kind === 'locked' ? 409 : 400;
      return reply.status(status).send({ error: err.message });
    }
    logger.error({ err }, 'books: batch call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };
  const goodRowIds = (reply: FastifyReply, rowIds: unknown): rowIds is string[] => {
    if (Array.isArray(rowIds) && rowIds.every(r => typeof r === 'string' && r.length > 0 && r.length <= 100)) return true;
    void reply.status(400).send({ error: 'row_ids must be a list of row ids' });
    return false;
  };
  const goodBatchId = (reply: FastifyReply, id: string): boolean => {
    if (BATCH_ID.test(id)) return true;
    void reply.status(400).send({ error: 'Bad batch id' });
    return false;
  };

  // -- the books agent -------------------------------------------------------------------------------------------

  app.post<{ Body: { batch?: { batch_id?: unknown; rows?: unknown }; report?: unknown } }>('/books/batches', BIG, async (request, reply) => {
    if (!(await authorised(request, reply))) return reply;
    try {
      const { batchId, rows, report } = validatePush(request.body?.batch?.batch_id, request.body?.batch?.rows, request.body?.report);
      const n = await batchStore.upsertBatch(batchId, report, rows);
      logger.info({ batchId, rows: n }, 'books: batch stored');
      return reply.header('Cache-Control', 'no-store').send({ ok: true, rows: n });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // The Mac mini poster is retired (ADR-109): Curia posts approved rows itself, so these two routes hand nothing over and take
  // nothing back. A poster that is still running somewhere finds no rows to post, and cannot report a result on a row Curia
  // handled (recordResults accepts a `posted` result for any row that was handed out, so it is refused here).
  app.get('/books/batches/approved', RATE, async (request, reply) => {
    if (!(await authorised(request, reply))) return reply;
    return reply.header('Cache-Control', 'no-store').send({ batches: [] });
  });

  app.post<{ Params: { id: string } }>('/books/batches/:id/results', BIG, async (request, reply) => {
    if (!(await authorised(request, reply))) return reply;
    if (!goodBatchId(reply, request.params.id)) return reply;
    logger.warn({ batchId: request.params.id }, 'books: a result was sent by the retired poster and was ignored');
    return reply.status(410).send({ error: 'Posting is done by Curia now: this route is retired and recorded nothing' });
  });

  // -- the owner, signed in --------------------------------------------------------------------------------------

  app.get('/api/books/batches', RATE, async (request, reply) => {
    if (!assertSecret(request, reply, webAppBootstrapSecret, sessions)) return reply;
    try {
      return reply.header('Cache-Control', 'no-store').send({ batches: await batchStore.listBatches() });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/books/batches/:id', RATE, async (request, reply) => {
    if (!assertSecret(request, reply, webAppBootstrapSecret, sessions)) return reply;
    if (!goodBatchId(reply, request.params.id)) return reply;
    try {
      return reply.header('Cache-Control', 'no-store').send(await batchStore.getBatch(request.params.id));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { id: string; rowId: string }; Body: { edits?: unknown } }>('/api/books/batches/:id/rows/:rowId', RATE, async (request, reply) => {
    if (!assertSecret(request, reply, webAppBootstrapSecret, sessions)) return reply;
    if (!goodBatchId(reply, request.params.id)) return reply;
    if (request.params.rowId.length > 100) return reply.status(400).send({ error: 'Bad row id' });
    try {
      const row = await batchStore.editRow(request.params.id, request.params.rowId, request.body?.edits);
      return reply.header('Cache-Control', 'no-store').send({ row });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: { row_ids?: unknown; decision?: unknown } }>('/api/books/batches/:id/decide', RATE, async (request, reply) => {
    if (!assertSecret(request, reply, webAppBootstrapSecret, sessions)) return reply;
    if (!goodBatchId(reply, request.params.id)) return reply;
    const { row_ids: rowIds, decision } = request.body ?? {};
    if (!goodRowIds(reply, rowIds)) return reply;
    if (decision !== 'approved' && decision !== 'skipped' && decision !== 'pending') {
      return reply.status(400).send({ error: 'decision must be approved, skipped or pending' });
    }
    try {
      const updated = await batchStore.decide(request.params.id, rowIds, decision as Decision);
      logger.info({ batchId: request.params.id, decision, updated }, 'books: rows decided');
      return reply.header('Cache-Control', 'no-store').send({ ok: true, updated });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // The owner finishes these rows in QuickBooks, so the account must be one QuickBooks has, by the name the poster
  // looks it up by. Without the lists the rows are not sent: the poster would only refuse them later.
  app.post<{ Params: { id: string }; Body: { row_ids?: unknown } }>('/api/books/batches/:id/send-unreconciled', RATE, async (request, reply) => {
    if (!assertSecret(request, reply, webAppBootstrapSecret, sessions)) return reply;
    if (!goodBatchId(reply, request.params.id)) return reply;
    const rowIds = request.body?.row_ids;
    if (!goodRowIds(reply, rowIds)) return reply;
    try {
      const lists = qboLists ? await qboLists.lists() : null;
      if (!lists?.connected) {
        return reply.status(409).send({ error: `QuickBooks is needed to check the accounts: ${lists?.message ?? 'it is not connected'}` });
      }
      const accounts = new Set([...lists.expenseAccounts, ...lists.paymentAccounts].map(a => a.name));
      const updated = await batchStore.sendUnreconciled(request.params.id, rowIds, accounts);
      logger.info({ batchId: request.params.id, updated }, 'books: rows sent to QuickBooks unreconciled');
      return reply.header('Cache-Control', 'no-store').send({ ok: true, updated });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
