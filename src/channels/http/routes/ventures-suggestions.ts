// ventures-suggestions.ts — to-do suggestions from email, and which mailboxes are read for them (ADR-106). Owner only.
//
//   GET   /api/ventures/suggestions                        — {suggestions, mailboxes}
//   POST  /api/ventures/suggestions/:number/add            — {projectId (string or null), title?, dueOn?}
//   POST  /api/ventures/suggestions/:number/dismiss
//   PATCH /api/ventures/suggestions/mailboxes/:id          — {suggestTodos}

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { SuggestionDecider, Approval } from '../../../todo-suggestions/decide.js';
import type { TodoSuggestionRepo } from '../../../todo-suggestions/repo.js';
import { VentureError } from '../../../ventures/venture-error.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';

export interface VentureSuggestionRouteOptions {
  logger: Logger;
  repo: Pick<TodoSuggestionRepo, 'pending' | 'mailboxes' | 'setSuggestTodos'>;
  decider: Pick<SuggestionDecider, 'decide'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

export async function ventureSuggestionRoutes(app: FastifyInstance, options: VentureSuggestionRouteOptions): Promise<void> {
  const { logger, repo, decider, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 4 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof VentureError) {
      return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
    }
    logger.error({ err }, 'ventures suggestions: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };

  app.get('/api/ventures/suggestions', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      const [suggestions, mailboxes] = await Promise.all([repo.pending(), repo.mailboxes()]);
      return noStore(reply).send({
        suggestions,
        // Never the grant's secret name.
        mailboxes: mailboxes.filter(m => m.enabled && m.canRead).map(m => ({
          id: m.id, name: m.name, address: m.address, ownerKind: m.ownerKind, suggestTodos: m.suggestTodos,
          problem: m.suggestTodos ? m.problem : null,
        })),
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  const decide = async (reply: FastifyReply, add: Approval[], dismiss: number[]) => {
    try {
      const done = await decider.decide(add, dismiss);
      const refused = done.refused[0];
      if (refused) return reply.status(409).send({ error: refused.reason });
      return noStore(reply).send({ ok: true });
    } catch (err) {
      return fail(reply, err);
    }
  };

  app.post<{ Params: { number: string }; Body: { projectId?: unknown; title?: unknown; dueOn?: unknown } | undefined }>(
    '/api/ventures/suggestions/:number/add', RATE, async (request, reply) => {
      if (!owner(request, reply)) return reply;
      const { projectId, title, dueOn } = request.body ?? {};
      if (projectId !== null && !(typeof projectId === 'string' && isUuid(projectId))) {
        return reply.status(400).send({ error: 'Choose a project, or no project' });
      }
      return decide(reply, [{
        number: Number(request.params.number), projectId,
        ...(typeof title === 'string' ? { title } : {}),
        ...(typeof dueOn === 'string' || dueOn === null ? { dueOn } : {}),
      }], []);
    });

  app.post<{ Params: { number: string } }>('/api/ventures/suggestions/:number/dismiss', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    return decide(reply, [], [Number(request.params.number)]);
  });

  app.patch<{ Params: { id: string }; Body: { suggestTodos?: unknown } | undefined }>('/api/ventures/suggestions/mailboxes/:id', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const on = request.body?.suggestTodos;
    if (!isUuid(request.params.id) || typeof on !== 'boolean') return reply.status(400).send({ error: 'A mailbox and on or off are required' });
    try {
      if (!await repo.setSuggestTodos(request.params.id, on, new Date())) return reply.status(404).send({ error: 'No such mailbox' });
      return noStore(reply).send({ ok: true });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
