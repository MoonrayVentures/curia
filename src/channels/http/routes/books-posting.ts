// books-posting.ts — the Posting view: what happened to each approved row, and what posting each waiting row would do.
//
//   GET /api/books/posting — { setup, counts, waiting, rows } for the signed-in owner. Reads only: nothing is sent to QuickBooks.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { PostingView } from '../../../books/posting/posting-view.js';
import { assertSecret, type SessionStore } from '../session-auth.js';

export interface BooksPostingRouteOptions {
  logger: Logger;
  view: Pick<PostingView, 'view'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

export async function booksPostingRoutes(app: FastifyInstance, options: BooksPostingRouteOptions): Promise<void> {
  const { logger, view, webAppBootstrapSecret, sessions } = options;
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
}
