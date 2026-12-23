// books-posting.ts — the Posting view: what happened to each approved row, and what posting each waiting row would do.
//
//   GET  /api/books/posting             — { setup, counts, waiting, rows } for the signed-in owner. Reads only.
//   POST /api/books/posting/post        — post the next approved rows to QuickBooks (ADR-109): the only way anything is sent
//   POST /api/books/posting/check       — { batchId, rowId }: look in QuickBooks for an attempt with no clear answer
//   POST /api/books/posting/drop        — { batchId, rowId }: forget an attempt QuickBooks does not hold, so the row is posted afresh

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { PostingView } from '../../../books/posting/posting-view.js';
import { PostingSender, SendError } from '../../../books/posting/posting-sender.js';
import { assertSecret, type SessionStore } from '../session-auth.js';

export interface BooksPostingRouteOptions {
  logger: Logger;
  view: Pick<PostingView, 'view'>;
  sender: Pick<PostingSender, 'post' | 'check' | 'drop'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

export async function booksPostingRoutes(app: FastifyInstance, options: BooksPostingRouteOptions): Promise<void> {
  const { logger, view, sender, webAppBootstrapSecret, sessions } = options;
  // Reading QuickBooks takes a moment: a lower limit than the page's other reads.
  const RATE = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);

  app.get('/api/books/posting', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return reply.header('Cache-Control', 'no-store').send(await view.view());
    } catch (err) {
      logger.error({ err }, 'books: could not build the posting view');
      return reply.status(500).send({ error: 'Internal error' });
    }
  });

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof SendError) return reply.status(err.kind === 'invalid' ? 400 : 409).send({ error: err.message });
    logger.error({ err }, 'books: posting failed');
    return reply.status(500).send({ error: 'Internal error' });
  };
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  // A press of Post makes up to a slice of writes to QuickBooks, one after the other: few are allowed.
  const POST = { bodyLimit: 1024, config: { rateLimit: { max: 6, timeWindow: '1 minute' } } };
  const ROW = { bodyLimit: 4 * 1024, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  const rowOf = (body: { batchId?: unknown; rowId?: unknown } | undefined): { batchId: string; rowId: string } | null =>
    typeof body?.batchId === 'string' && typeof body.rowId === 'string' && body.batchId.length > 0 && body.batchId.length <= 200 && body.rowId.length > 0 && body.rowId.length <= 200
      ? { batchId: body.batchId, rowId: body.rowId } : null;

  app.post('/api/books/posting/post', POST, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      const run = await sender.post();
      logger.info({ ...run }, 'books: the owner pressed Post');
      return noStore(reply).send({ ok: true, ...run });
    } catch (err) {
      return fail(reply, err);
    }
  });

  for (const action of ['check', 'drop'] as const) {
    app.post<{ Body: { batchId?: unknown; rowId?: unknown } | undefined }>(`/api/books/posting/${action}`, ROW, async (request, reply) => {
      if (!owner(request, reply)) return reply;
      const row = rowOf(request.body);
      if (!row) return reply.status(400).send({ error: 'batchId and rowId are required' });
      try {
        if (action === 'drop') {
          await sender.drop(row.batchId, row.rowId);
          return noStore(reply).send({ ok: true });
        }
        return noStore(reply).send({ ok: true, ...(await sender.check(row.batchId, row.rowId)) });
      } catch (err) {
        return fail(reply, err);
      }
    });
  }
}
