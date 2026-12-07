// project-contacts.ts — contacts on projects and the company-domain review (ADR-103). Owner's console only.
//
//   GET    /api/contacts/organizations                         — company domains with suggestions and decisions
//   POST   /api/contacts/organizations/suggest                 — name the next batch of unnamed domains
//   POST   /api/contacts/organizations/apply                   — {rows: [{domain, organization, projectId}]}
//   GET    /api/ventures/nodes/:id/contacts                    — the project's contacts
//   POST   /api/ventures/nodes/:id/contacts                    — {contactId, role?}
//   PATCH  /api/ventures/nodes/:id/contacts/:contactId         — {role}
//   DELETE /api/ventures/nodes/:id/contacts/:contactId

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { InfraLlm } from '../../../skills/infra-llm.js';
import { fetchHomepage, type Homepage } from '../../../project-contacts/homepage.js';
import { isContactRole, ProjectContactError, type DomainDecision, type ProjectContactsRepo } from '../../../project-contacts/repo.js';
import { suggestNames } from '../../../project-contacts/suggest-names.js';
import { isUuid } from '../../../util/uuid.js';
import { assertSecret, type SessionStore } from '../session-auth.js';

const BATCH = 20;
const MAX_ROWS = 300;

export interface ProjectContactRouteOptions {
  logger: Logger;
  repo: ProjectContactsRepo;
  llm?: Pick<InfraLlm, 'extract'>;
  homepage?: (domain: string) => Promise<Homepage | undefined>;
  /** Called after membership changes, to bring the knowledge graph up to date. */
  changed?: () => void;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

export async function projectContactRoutes(app: FastifyInstance, options: ProjectContactRouteOptions): Promise<void> {
  const { logger, repo, llm, homepage = fetchHomepage, webAppBootstrapSecret, sessions, changed = () => {} } = options;
  const RATE = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  // Each suggest call fetches websites and calls a model.
  const SUGGEST = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
  const owner = (request: FastifyRequest, reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const bad = (reply: FastifyReply, error: string) => reply.status(400).send({ error });
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof ProjectContactError) return reply.status(err.code === 'not_found' ? 404 : 400).send({ error: err.message });
    logger.error({ err }, 'project contacts: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };

  app.get('/api/contacts/organizations', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return noStore(reply).send({ domains: await repo.domains() });
    } catch (err) { return fail(reply, err); }
  });

  app.post('/api/contacts/organizations/suggest', SUGGEST, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!llm) return reply.status(503).send({ error: 'No model is configured to look names up.' });
    try {
      const unnamed = (await repo.domains()).filter(d => d.suggestedName === null && !d.reviewed);
      const batch = unnamed.slice(0, BATCH).map(d => d.domain);
      if (batch.length > 0) await repo.saveSuggestions(await suggestNames(batch, llm, homepage));
      return noStore(reply).send({ suggested: batch.length, remaining: unnamed.length - batch.length });
    } catch (err) { return fail(reply, err); }
  });

  app.post('/api/contacts/organizations/apply', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const rows = (request.body as { rows?: unknown } | null)?.rows;
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_ROWS) return bad(reply, `rows must be a list of 1 to ${MAX_ROWS}`);
    const decisions: DomainDecision[] = [];
    for (const row of rows as Array<Partial<DomainDecision> | null>) {
      if (typeof row?.domain !== 'string' || typeof row.organization !== 'string' || (row.projectId !== null && !isUuid(String(row.projectId)))) {
        return bad(reply, 'Each row needs a domain, an organization and a projectId (or null)');
      }
      decisions.push({ domain: row.domain, organization: row.organization, projectId: row.projectId ?? null });
    }
    try {
      return reply.send(await repo.apply(decisions));
    } catch (err) {
      return fail(reply, err);
    } finally {
      // A failure part way through still leaves the earlier rows applied.
      changed();
    }
  });

  type Params = { id: string; contactId: string };
  const roleOf = (reply: FastifyReply, role: unknown) => {
    if (role === undefined || role === null || role === '') return { role: null };
    if (isContactRole(role)) return { role };
    void bad(reply, 'That is not a role');
    return undefined;
  };

  app.get('/api/ventures/nodes/:id/contacts', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const { id } = request.params as Params;
    if (!isUuid(id)) return bad(reply, 'Invalid project id');
    try {
      return noStore(reply).send({ contacts: await repo.forProject(id) });
    } catch (err) { return fail(reply, err); }
  });

  app.post('/api/ventures/nodes/:id/contacts', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const { id } = request.params as Params;
    const body = (request.body ?? {}) as { contactId?: unknown; role?: unknown };
    if (!isUuid(id) || typeof body.contactId !== 'string' || !isUuid(body.contactId)) return bad(reply, 'Invalid project or contact id');
    const role = roleOf(reply, body.role);
    if (!role) return reply;
    try {
      await repo.add(id, body.contactId, role.role);
      changed();
      return reply.send({ ok: true });
    } catch (err) { return fail(reply, err); }
  });

  app.patch('/api/ventures/nodes/:id/contacts/:contactId', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const { id, contactId } = request.params as Params;
    if (!isUuid(id) || !isUuid(contactId)) return bad(reply, 'Invalid project or contact id');
    const role = roleOf(reply, (request.body as { role?: unknown } | null)?.role);
    if (!role) return reply;
    try {
      await repo.setRole(id, contactId, role.role);
      changed();
      return reply.send({ ok: true });
    } catch (err) { return fail(reply, err); }
  });

  app.delete('/api/ventures/nodes/:id/contacts/:contactId', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const { id, contactId } = request.params as Params;
    if (!isUuid(id) || !isUuid(contactId)) return bad(reply, 'Invalid project or contact id');
    try {
      await repo.remove(id, contactId);
      changed();
      return reply.send({ ok: true });
    } catch (err) { return fail(reply, err); }
  });
}
