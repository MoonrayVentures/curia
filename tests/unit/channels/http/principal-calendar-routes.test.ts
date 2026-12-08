import { describe, it, expect, vi, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { principalCalendarRoutes } from '../../../../src/channels/http/routes/principal-calendar.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';
import { createSilentLogger } from '../../../../src/logger.js';

const AUTH = { 'x-web-bootstrap-secret': 'secret' };
const SCOPE = 'https://www.googleapis.com/auth/';

let app: FastifyInstance | undefined;
afterEach(async () => { await app?.close(); });

async function setup(grant: { email?: string; scope?: string[] } = {}, calendarsStatus = 200) {
  const vault = new Map([['nylas_api_key', 'key'], ['nylas_region', 'eu']]);
  const fetchImpl = vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.includes('/calendars')) return new Response('{}', { status: calendarsStatus });
    return new Response(JSON.stringify({ data: { email: 'owner@example.com', scope: [`${SCOPE}calendar`], ...grant } }));
  });
  app = Fastify();
  await app.register(cookie);
  await app.register(principalCalendarRoutes, {
    logger: createSilentLogger(),
    secrets: {
      get: async (name) => vault.get(name) ?? null,
      set: async (name, value) => void vault.set(name, value),
      delete: async (name) => void vault.delete(name),
    },
    emailAccounts: { list: async () => [{ selfEmail: 'ea@example.com' }] as never },
    fetchImpl,
    webAppBootstrapSecret: 'secret',
    sessions: new Map() as unknown as SessionStore,
  });
  const put = (grantId: string) => app!.inject({ method: 'PUT', url: '/api/principal-calendar', headers: AUTH, payload: { grantId } });
  return { vault, fetchImpl, put };
}

describe('principal calendar routes', () => {
  it('requires the owner', async () => {
    await setup();
    const res = await app!.inject({ method: 'GET', url: '/api/principal-calendar' });
    expect(res.statusCode).toBe(401);
  });

  it('checks the grant in the right region, saves it and never returns it', async () => {
    const t = await setup();
    const res = await t.put('grant-1');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ connected: true, address: 'owner@example.com', mailAccess: false, problem: null, restartNeeded: true });
    expect(res.body).not.toContain('grant-1');
    expect(t.vault.get('ceo_nylas_grant_id')).toBe('grant-1');
    expect(String(t.fetchImpl.mock.calls[0]![0])).toBe('https://api.eu.nylas.com/v3/grants/grant-1');

    const removed = await app!.inject({ method: 'DELETE', url: '/api/principal-calendar', headers: AUTH });
    expect(removed.json()).toMatchObject({ connected: false, restartNeeded: false });
  });

  it('says when the connection also reaches email', async () => {
    const t = await setup({ scope: [`${SCOPE}calendar`, `${SCOPE}gmail.modify`] });
    expect((await t.put('grant-1')).json()).toMatchObject({ mailAccess: true });
  });

  it.each([
    ['the assistant’s own mailbox', { email: 'EA@example.com' }, 200, 'assistant'],
    ['a read-only calendar', { scope: [`${SCOPE}calendar.readonly`] }, 200, 'only read'],
    ['no calendar permission', { scope: [`${SCOPE}gmail.modify`] }, 403, 'no calendar permission'],
  ])('refuses %s without saving', async (_what, grant, status, said) => {
    const t = await setup(grant, status);
    const res = await t.put('grant-1');
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain(said);
    expect(t.vault.has('ceo_nylas_grant_id')).toBe(false);
  });
});
