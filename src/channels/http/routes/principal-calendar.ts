// principal-calendar.ts — connect the principal's own calendar from the console.
//
// Calendar tools act as the principal (#1217), through the grant in the vault at ceo_nylas_grant_id. This is the one
// place the console writes it. The grant is checked with Nylas first and never sent back to the page.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from '../../../logger.js';
import { NYLAS_REGIONS, type NylasRegion } from '../../../phone-inbox/nylas-mailbox.js';
import type { EmailAccountsRepo } from '../../email/email-accounts-repo.js';
import { assertSecret, type SessionStore } from '../session-auth.js';

const GRANT_SECRET = 'ceo_nylas_grant_id';
const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/';
const WRITE_SCOPES = [`${GOOGLE_SCOPE}calendar`, `${GOOGLE_SCOPE}calendar.events`];

export interface PrincipalCalendarRouteOptions {
  logger: Logger;
  secrets: {
    get(name: string): Promise<string | null>;
    set(name: string, value: string): Promise<void>;
    delete(name: string): Promise<void>;
  };
  emailAccounts: Pick<EmailAccountsRepo, 'list'>;
  fetchImpl?: typeof fetch;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

type Lookup =
  | { ok: true; address: string | null; mailAccess: boolean }
  | { ok: false; reason: string };

export async function principalCalendarRoutes(app: FastifyInstance, options: PrincipalCalendarRouteOptions): Promise<void> {
  const { logger, secrets, emailAccounts, webAppBootstrapSecret, sessions } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const RATE = { bodyLimit: 4 * 1024, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
  const owner = (request: FastifyRequest, reply: FastifyReply): boolean =>
    assertSecret(request, reply, webAppBootstrapSecret, sessions);

  const saved = async (): Promise<string> => (await secrets.get(GRANT_SECRET))?.trim() ?? '';
  // The calendar client is built once at boot, so a change since then needs a restart.
  const atBoot = await saved();

  /** Ask Nylas whose grant this is and whether it can read calendars. */
  async function lookup(grantId: string): Promise<Lookup> {
    const apiKey = (await secrets.get('nylas_api_key'))?.trim();
    if (!apiKey) return { ok: false, reason: 'Set the Nylas API key first.' };
    const region = (await secrets.get('nylas_region'))?.trim().toLowerCase() || 'us';
    if (!(region in NYLAS_REGIONS)) return { ok: false, reason: "The Nylas region setting must be 'us' or 'eu'." };
    const base = `${NYLAS_REGIONS[region as NylasRegion]}/v3/grants/${encodeURIComponent(grantId)}`;
    const get = (url: string) =>
      fetchImpl(url, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
    try {
      const grant = await get(base);
      if (!grant.ok) {
        return { ok: false, reason: 'Nylas did not accept that grant ID. Check it was copied whole and the account is still connected.' };
      }
      const { data } = (await grant.json()) as { data?: { email?: unknown; scope?: unknown; grant_status?: unknown } };
      if (data?.grant_status === 'invalid') {
        return { ok: false, reason: 'That account needs to be signed in again in the Nylas dashboard.' };
      }
      const scopes = Array.isArray(data?.scope) ? data.scope.filter((s): s is string => typeof s === 'string') : [];
      const calendarScopes = scopes.filter((s) => s.startsWith(`${GOOGLE_SCOPE}calendar`));
      if (calendarScopes.length > 0 && !calendarScopes.some((s) => WRITE_SCOPES.includes(s))) {
        return { ok: false, reason: 'That connection can only read the calendar. Sign in again with permission to edit events.' };
      }
      if (!(await get(`${base}/calendars?limit=1`)).ok) {
        return { ok: false, reason: 'That connection has no calendar permission. Sign in again in Nylas and include the calendar.' };
      }
      return {
        ok: true,
        address: typeof data?.email === 'string' ? data.email : null,
        mailAccess: scopes.some((s) => s.startsWith(`${GOOGLE_SCOPE}gmail`) || s.startsWith('https://mail.google.com')),
      };
    } catch {
      // The error can carry the request URL, which holds the grant id, so it is not passed on.
      return { ok: false, reason: 'Could not reach Nylas to check the connection. Try again.' };
    }
  }

  async function status() {
    const grantId = await saved();
    const restartNeeded = grantId !== atBoot;
    if (!grantId) return { connected: false, address: null, mailAccess: false, problem: null, restartNeeded };
    const found = await lookup(grantId);
    return {
      connected: true,
      address: found.ok ? found.address : null,
      mailAccess: found.ok && found.mailAccess,
      problem: found.ok ? null : found.reason,
      restartNeeded,
    };
  }

  const fail = (reply: FastifyReply, err: unknown) => {
    logger.error({ err }, 'principal calendar: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };

  app.get('/api/principal-calendar', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return reply.header('Cache-Control', 'no-store').send(await status());
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Body: { grantId?: unknown } | undefined }>('/api/principal-calendar', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const value = request.body?.grantId;
    const grantId = typeof value === 'string' ? value.trim() : '';
    if (!grantId || grantId.length > 200) return reply.status(400).send({ error: 'Enter the Nylas grant ID.' });
    try {
      const found = await lookup(grantId);
      if (!found.ok) return reply.status(400).send({ error: found.reason });
      const address = found.address?.toLowerCase();
      if (address && (await emailAccounts.list()).some((account) => account.selfEmail.toLowerCase() === address)) {
        return reply.status(400).send({ error: `That grant is for ${found.address}, the assistant's own mailbox. Use the grant for your account.` });
      }
      await secrets.set(GRANT_SECRET, grantId);
      logger.info('principal calendar: connected from the console');
      return reply.send(await status());
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete('/api/principal-calendar', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      await secrets.delete(GRANT_SECRET);
      logger.info('principal calendar: disconnected from the console');
      return reply.send(await status());
    } catch (err) {
      return fail(reply, err);
    }
  });
}
