import { describe, it, expect, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { booksPostingRoutes } from '../../../../../src/channels/http/routes/books-posting.js';
import { createSilentLogger } from '../../../../../src/logger.js';
import { hashToken } from '../../../../../src/channels/http/session-auth.js';

const session = { cookie: 'curia_session=sess' };

describe('books posting route', () => {
  let app: FastifyInstance;
  afterEach(async () => app?.close());

  async function build(view: () => Promise<unknown>) {
    app = Fastify();
    const sessions = new Map<string, number>([[hashToken('sess'), Date.now() + 60_000]]);
    app.addHook('onRequest', async req => {
      const m = /curia_session=([^;]+)/.exec(req.headers.cookie ?? '');
      (req as unknown as { cookies: Record<string, string> }).cookies = m ? { curia_session: m[1]! } : {};
    });
    await app.register(booksPostingRoutes, { logger: createSilentLogger(), view: { view } as never, webAppBootstrapSecret: 'boot', sessions });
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
});
