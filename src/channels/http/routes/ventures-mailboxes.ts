// ventures-mailboxes.ts — the mailboxes a project uses, on its Email tab (ADR-102). The owner's console only.
//
//   GET    /api/ventures/nodes/:id/mailboxes                — {links, mailboxes}: this project's links, and every mailbox
//   POST   /api/ventures/nodes/:id/mailboxes                — {mailboxId}: link an existing mailbox, draft-only and triage
//   PATCH  /api/ventures/nodes/:id/mailboxes/:mailboxId     — exactly one of sendMode, replyFromMailboxId, inboundHandling, isDefault
//   DELETE /api/ventures/nodes/:id/mailboxes/:mailboxId     — unlink
//   POST   /api/ventures/mailboxes                          — {address, grantId, projectId}: connect one of the owner's own
//                                                             mailboxes and link it. The EA's accounts are added in Settings.
//
// A grant id is checked with one read, written to the vault, and never sent back. Every route needs the signed-in owner;
// nothing here is reachable by an agent.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { EmailAccountsRepo } from '../../email/email-accounts-repo.js';
import { checkNylasGrant } from '../../../mailboxes/grant-check.js';
import {
  INBOUND_HANDLINGS,
  MailboxError,
  type InboundHandling,
  type MailboxesRepo,
  type MailboxRow,
} from '../../../mailboxes/mailboxes-repo.js';
import { seedMailboxes, type SeedSecrets } from '../../../mailboxes/seed.js';
import { isSendMode } from '../../../mailboxes/send-mode.js';
import { isUuid } from '../../../util/uuid.js';
import { assertSecret, type SessionStore } from '../session-auth.js';

export interface VentureMailboxRouteOptions {
  logger: Logger;
  mailboxes: MailboxesRepo;
  emailAccounts: Pick<EmailAccountsRepo, 'list'>;
  secrets: SeedSecrets & { set(name: string, value: string): Promise<void> };
  /** Called after a change that alters which mailboxes are triaged. */
  onChanged?: () => Promise<void>;
  fetchImpl?: typeof fetch;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

/** A mailbox name from its address: the shape the registry and the triage tables accept (60 characters at most). */
export function mailboxNameFor(address: string): string {
  return address.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '').slice(0, 60);
}

export async function ventureMailboxRoutes(app: FastifyInstance, options: VentureMailboxRouteOptions): Promise<void> {
  const { logger, mailboxes, emailAccounts, secrets, onChanged, fetchImpl, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 8 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  // Connecting calls Nylas and writes the vault.
  const CONNECT = { bodyLimit: 8 * 1024, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof MailboxError) {
      return reply.status(err.code === 'not_found' ? 404 : err.code === 'conflict' ? 409 : 400).send({ error: err.message });
    }
    logger.error({ err }, 'project mailboxes: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };
  const needIds = (reply: FastifyReply, ...ids: string[]): boolean => {
    if (ids.every(isUuid)) return true;
    reply.status(400).send({ error: 'A project and mailbox id are required' });
    return false;
  };
  const changed = async (): Promise<void> => {
    try {
      await onChanged?.();
    } catch (err) {
      // The change is saved; triage picks it up at its next restart.
      logger.warn({ err }, 'project mailboxes: could not restart triage after the change');
    }
  };
  /** What the page is told about a mailbox. The vault key name stays here. */
  const view = (m: MailboxRow, secretNames: Set<string>) => ({
    id: m.id,
    name: m.name,
    address: m.address,
    ownerKind: m.ownerKind,
    canTriage: m.canTriage,
    canSend: m.canSend,
    enabled: m.enabled,
    connected: secretNames.has(m.grantSecretKey),
  });

  app.get<{ Params: { id: string } }>('/api/ventures/nodes/:id/mailboxes', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!needIds(reply, request.params.id)) return reply;
    try {
      // Picks up an email account added in Settings since boot. Adds what is missing; changes nothing.
      await seedMailboxes({ repo: mailboxes, emailAccounts, secrets, logger });
      const [links, all, names] = await Promise.all([mailboxes.linksForProject(request.params.id), mailboxes.list(), secrets.list()]);
      const secretNames = new Set(names);
      return noStore(reply).send({
        links: links.map((l) => ({
          mailboxId: l.mailboxId,
          isDefault: l.isDefault,
          inboundHandling: l.inboundHandling,
          replyFromMailboxId: l.replyFromMailboxId,
          sendMode: l.sendMode,
        })),
        mailboxes: all.map((m) => view(m, secretNames)),
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: { mailboxId?: unknown } | undefined }>('/api/ventures/nodes/:id/mailboxes', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const mailboxId = typeof request.body?.mailboxId === 'string' ? request.body.mailboxId : '';
    if (!needIds(reply, request.params.id, mailboxId)) return reply;
    try {
      await mailboxes.link(request.params.id, mailboxId);
      await changed();
      return noStore(reply).status(201).send({ ok: true });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { id: string; mailboxId: string }; Body: Record<string, unknown> | undefined }>(
    '/api/ventures/nodes/:id/mailboxes/:mailboxId',
    RATE,
    async (request, reply) => {
      if (!owner(request, reply)) return reply;
      const { id, mailboxId } = request.params;
      if (!needIds(reply, id, mailboxId)) return reply;
      const entries = Object.entries(request.body ?? {});
      const only = entries.length === 1 ? entries[0] : undefined;
      const bad = () => reply.status(400).send({ error: 'Send exactly one of sendMode, replyFromMailboxId, inboundHandling or isDefault.' });
      if (!only) return bad();
      const [field, value] = only;
      try {
        if (field === 'sendMode' && isSendMode(value)) {
          await mailboxes.setSendMode(id, mailboxId, value);
        } else if (field === 'inboundHandling' && (INBOUND_HANDLINGS as readonly unknown[]).includes(value)) {
          await mailboxes.setInboundHandling(id, mailboxId, value as InboundHandling); // checked against the list
        } else if (field === 'replyFromMailboxId' && (value === null || (typeof value === 'string' && isUuid(value)))) {
          await mailboxes.setReplyFrom(id, mailboxId, value);
        } else if (field === 'isDefault' && typeof value === 'boolean') {
          if (value) await mailboxes.setDefault(id, mailboxId);
          else await mailboxes.clearDefault(id, mailboxId);
        } else {
          return bad();
        }
        await changed();
        return noStore(reply).send({ ok: true });
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  app.delete<{ Params: { id: string; mailboxId: string } }>('/api/ventures/nodes/:id/mailboxes/:mailboxId', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const { id, mailboxId } = request.params;
    if (!needIds(reply, id, mailboxId)) return reply;
    try {
      if (!(await mailboxes.unlink(id, mailboxId))) return reply.status(404).send({ error: 'That mailbox is not linked to this project.' });
      await changed();
      return noStore(reply).send({ ok: true });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Body: { address?: unknown; grantId?: unknown; projectId?: unknown } | undefined }>('/api/ventures/mailboxes', CONNECT, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
    const address = text(request.body?.address);
    const grantId = text(request.body?.grantId);
    const projectId = text(request.body?.projectId);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || address.length > 320) return reply.status(400).send({ error: 'Enter the mailbox address.' });
    if (!grantId || grantId.length > 200) return reply.status(400).send({ error: 'Enter the Nylas grant ID.' });
    if (!needIds(reply, projectId)) return reply;
    try {
      const existing = await mailboxes.list();
      if (existing.some((m) => m.address?.toLowerCase() === address.toLowerCase())) {
        return reply.status(409).send({ error: 'That address is already registered. Link it from the list instead.' });
      }
      const apiKey = (await secrets.get('nylas_api_key'))?.trim();
      if (!apiKey) return reply.status(400).send({ error: 'Set the Nylas API key in Settings first.' });
      const region = (await secrets.get('nylas_region'))?.trim().toLowerCase() || 'us';
      const check = await checkNylasGrant({ apiKey, region, grantId }, fetchImpl);
      if (!check.ok) return reply.status(400).send({ error: check.reason });

      const name = mailboxNameFor(address);
      const grantSecretKey = `mailbox.${name}.nylas_grant_id`;
      // The row first, so a duplicate is refused before any grant is written over; a failed vault write or link undoes it.
      const mailbox = await mailboxes.create({ name, address, ownerKind: 'principal', grantSecretKey });
      try {
        await secrets.set(grantSecretKey, grantId);
        await mailboxes.link(projectId, mailbox.id);
      } catch (err) {
        await mailboxes.delete(mailbox.id);
        throw err;
      }
      logger.info({ mailbox: name }, 'project mailboxes: mailbox connected');
      await changed();
      return noStore(reply).status(201).send({ mailboxId: mailbox.id });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
