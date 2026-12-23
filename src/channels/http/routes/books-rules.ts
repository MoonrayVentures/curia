// books-rules.ts — the books rules document, for the owner's Books Rules tab.
//
//   GET /api/books/rules — the YAML text and when it was saved
//   PUT /api/books/rules — { yaml }: saved only if it passes the checks; a refusal says what is wrong (400)

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import { BooksRulesError, MAX_BOOKS_RULES_BYTES } from '../../../books/rules/books-rules.js';
import type { BooksRulesStore } from '../../../books/rules/books-rules-store.js';
import { assertSecret, type SessionStore } from '../session-auth.js';

export interface BooksRulesRouteOptions {
  logger: Logger;
  store: Pick<BooksRulesStore, 'get' | 'put'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

export async function booksRulesRoutes(app: FastifyInstance, options: BooksRulesRouteOptions): Promise<void> {
  const { logger, store, webAppBootstrapSecret, sessions } = options;
  const READ = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  // Room for the largest document once it is JSON-escaped.
  const WRITE = { bodyLimit: 2 * MAX_BOOKS_RULES_BYTES, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);

  app.get('/api/books/rules', READ, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return reply.header('Cache-Control', 'no-store').send(await store.get());
    } catch (err) {
      logger.error({ err }, 'books: could not read the rules');
      return reply.status(500).send({ error: 'Internal error' });
    }
  });

  app.put<{ Body: { yaml?: unknown } }>('/api/books/rules', WRITE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      const saved = await store.put(request.body?.yaml);
      logger.info('books: rules saved');
      return reply.header('Cache-Control', 'no-store').send({ ok: true, ...saved });
    } catch (err) {
      if (err instanceof BooksRulesError) return reply.status(400).send({ error: err.message });
      logger.error({ err }, 'books: could not save the rules');
      return reply.status(500).send({ error: 'Internal error' });
    }
  });
}
