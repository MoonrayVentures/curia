import { describe, it, expect, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { booksRuleProposalRoutes } from '../../../../../src/channels/http/routes/books-rule-proposals.js';
import { BooksProposalError } from '../../../../../src/books/rules/books-rule-proposals.js';
import { createSilentLogger } from '../../../../../src/logger.js';
import { hashToken } from '../../../../../src/channels/http/session-auth.js';

const session = { cookie: 'curia_session=sess' };
const ID = '3f2b1c8e-5a6d-4e7f-8a9b-0c1d2e3f4a5b';
const CHAT = 'chat-1';

describe('books rule proposal routes', () => {
  let app: FastifyInstance;
  afterEach(async () => app?.close());

  async function build(store: Record<string, unknown>) {
    app = Fastify();
    const sessions = new Map<string, number>([[hashToken('sess'), Date.now() + 60_000]]);
    app.addHook('onRequest', async req => {
      const m = /curia_session=([^;]+)/.exec(req.headers.cookie ?? '');
      (req as unknown as { cookies: Record<string, string> }).cookies = m ? { curia_session: m[1]! } : {};
    });
    await app.register(booksRuleProposalRoutes, { logger: createSilentLogger(), proposals: store as never, webAppBootstrapSecret: 'boot', sessions });
  }

  it('need the owner signed in', async () => {
    await build({ pending: vi.fn(), apply: vi.fn(), discard: vi.fn() });
    expect((await app.inject({ method: 'GET', url: `/api/books/rule-proposals?conversationId=${CHAT}` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: `/api/books/rule-proposals/${ID}/apply`, payload: { conversationId: CHAT } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: `/api/books/rule-proposals/${ID}/discard`, payload: { conversationId: CHAT } })).statusCode).toBe(401);
  });

  it('answers with the proposal waiting in a chat, or null, and wants the chat', async () => {
    const pending = vi.fn().mockResolvedValue({ id: ID, changes: [] });
    await build({ pending, apply: vi.fn(), discard: vi.fn() });
    const res = await app.inject({ method: 'GET', url: `/api/books/rule-proposals?conversationId=${CHAT}`, headers: session });
    expect(res.json()).toEqual({ proposal: { id: ID, changes: [] } });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(pending).toHaveBeenCalledWith(CHAT);
    expect((await app.inject({ method: 'GET', url: '/api/books/rule-proposals', headers: session })).statusCode).toBe(400);
  });

  it('applies and discards in the chat named, refusing a bad id', async () => {
    const apply = vi.fn().mockResolvedValue({ changes: 2 });
    const discard = vi.fn().mockResolvedValue(undefined);
    await build({ pending: vi.fn(), apply, discard });
    const done = await app.inject({ method: 'POST', url: `/api/books/rule-proposals/${ID}/apply`, headers: session, payload: { conversationId: CHAT } });
    expect(done.json()).toEqual({ ok: true, changes: 2 });
    expect(apply).toHaveBeenCalledWith(ID, CHAT);
    expect((await app.inject({ method: 'POST', url: `/api/books/rule-proposals/${ID}/discard`, headers: session, payload: { conversationId: CHAT } })).json()).toEqual({ ok: true });
    expect(discard).toHaveBeenCalledWith(ID, CHAT);
    expect((await app.inject({ method: 'POST', url: '/api/books/rule-proposals/not-an-id/apply', headers: session, payload: { conversationId: CHAT } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: `/api/books/rule-proposals/${ID}/apply`, headers: session, payload: {} })).statusCode).toBe(400);
  });

  it('answers 409 for a proposal no longer waiting or changed, 400 for a refusal, and 500 without detail otherwise', async () => {
    const apply = vi.fn()
      .mockRejectedValueOnce(new BooksProposalError('posting › memo has changed since this was proposed, so nothing was applied.', 'conflict'))
      .mockRejectedValueOnce(new BooksProposalError('That would make the rules invalid: x'))
      .mockRejectedValueOnce(new Error('connection string postgres://secret'));
    await build({ pending: vi.fn(), apply, discard: vi.fn() });
    const post = () => app.inject({ method: 'POST', url: `/api/books/rule-proposals/${ID}/apply`, headers: session, payload: { conversationId: CHAT } });
    const conflict = await post();
    expect([conflict.statusCode, conflict.json().error]).toEqual([409, expect.stringContaining('nothing was applied')]);
    expect((await post()).statusCode).toBe(400);
    const broken = await post();
    expect([broken.statusCode, broken.json()]).toEqual([500, { error: 'Internal error' }]);
  });
});
