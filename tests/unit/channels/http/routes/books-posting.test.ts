import { describe, it, expect, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { booksPostingRoutes } from '../../../../../src/channels/http/routes/books-posting.js';
import { SendError } from '../../../../../src/books/posting/posting-sender.js';
import { createSilentLogger } from '../../../../../src/logger.js';
import { hashToken } from '../../../../../src/channels/http/session-auth.js';

const session = { cookie: 'curia_session=sess' };

describe('books posting route', () => {
  let app: FastifyInstance;
  afterEach(async () => app?.close());

  async function build(view: () => Promise<unknown>, sender: Record<string, unknown> = {}) {
    app = Fastify();
    const sessions = new Map<string, number>([[hashToken('sess'), Date.now() + 60_000]]);
    app.addHook('onRequest', async req => {
      const m = /curia_session=([^;]+)/.exec(req.headers.cookie ?? '');
      (req as unknown as { cookies: Record<string, string> }).cookies = m ? { curia_session: m[1]! } : {};
    });
    await app.register(booksPostingRoutes, { logger: createSilentLogger(), view: { view } as never, sender: sender as never, webAppBootstrapSecret: 'boot', sessions });
  }

  it('needs the owner signed in', async () => {
    const view = vi.fn(async () => ({}));
    await build(view);
    expect((await app.inject({ method: 'GET', url: '/api/books/posting' })).statusCode).toBe(401);
    expect(view).not.toHaveBeenCalled();
  });

  it('answers with the view, never cached', async () => {
    await build(async () => ({ counts: { posted: 1 }, rows: [] }));
    const res = await app.inject({ method: 'GET', url: '/api/books/posting', headers: session });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({ counts: { posted: 1 }, rows: [] });
  });

  it('answers 500 without detail when it cannot be built', async () => {
    await build(async () => { throw new Error('postgres://secret'); });
    const res = await app.inject({ method: 'GET', url: '/api/books/posting', headers: session });
    expect([res.statusCode, res.json()]).toEqual([500, { error: 'Internal error' }]);
  });

  describe('Post, Check and Drop', () => {
    it('need the owner signed in, and do nothing without', async () => {
      const post = vi.fn();
      await build(async () => ({}), { post, check: vi.fn(), drop: vi.fn() });
      expect((await app.inject({ method: 'POST', url: '/api/books/posting/post' })).statusCode).toBe(401);
      expect((await app.inject({ method: 'POST', url: '/api/books/posting/check', payload: { batchId: 'b', rowId: 'r' } })).statusCode).toBe(401);
      expect((await app.inject({ method: 'POST', url: '/api/books/posting/drop', payload: { batchId: 'b', rowId: 'r' } })).statusCode).toBe(401);
      expect(post).not.toHaveBeenCalled();
    });

    it('Post answers with what the run did', async () => {
      const run = { posted: 2, failed: 0, manual: 1, skipped: 0, unclear: 0, more: false, stopped: null };
      await build(async () => ({}), { post: vi.fn(async () => run) });
      const res = await app.inject({ method: 'POST', url: '/api/books/posting/post', headers: session });
      expect(res.json()).toEqual({ ok: true, ...run });
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('Check and Drop take the row from the body, and refuse a missing or oversized one', async () => {
      const check = vi.fn(async () => ({ outcome: 'posted' }));
      const drop = vi.fn(async () => {});
      await build(async () => ({}), { check, drop });
      const send = (action: string, payload: unknown) => app.inject({ method: 'POST', url: `/api/books/posting/${action}`, headers: session, payload: payload as never });
      expect((await send('check', { batchId: 'b1', rowId: 'r 1' })).json()).toEqual({ ok: true, outcome: 'posted' });
      expect(check).toHaveBeenCalledWith('b1', 'r 1');
      expect((await send('drop', { batchId: 'b1', rowId: 'r1' })).json()).toEqual({ ok: true });
      expect(drop).toHaveBeenCalledWith('b1', 'r1');
      expect((await send('check', { batchId: 'b1' })).statusCode).toBe(400);
      expect((await send('drop', { batchId: 7, rowId: 'r' })).statusCode).toBe(400);
      expect((await send('drop', { batchId: 'b', rowId: 'x'.repeat(201) })).statusCode).toBe(400);
    });

    it('answers 409 for what cannot be done now and 400 for rules that cannot be used, and 500 without detail otherwise', async () => {
      const post = vi.fn()
        .mockRejectedValueOnce(new SendError('A posting run is already in progress'))
        .mockRejectedValueOnce(new SendError('The books rules are empty: add them on the Rules tab', 'invalid'))
        .mockRejectedValueOnce(new Error('postgres://secret'));
      await build(async () => ({}), { post });
      const go = () => app.inject({ method: 'POST', url: '/api/books/posting/post', headers: session });
      const busy = await go();
      expect([busy.statusCode, busy.json().error]).toEqual([409, 'A posting run is already in progress']);
      expect((await go()).statusCode).toBe(400);
      const broken = await go();
      expect([broken.statusCode, broken.json()]).toEqual([500, { error: 'Internal error' }]);
    });
  });
});
