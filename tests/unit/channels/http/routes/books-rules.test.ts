import { describe, it, expect, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { booksRulesRoutes } from '../../../../../src/channels/http/routes/books-rules.js';
import { BooksRulesError } from '../../../../../src/books/rules/books-rules.js';
import { createSilentLogger } from '../../../../../src/logger.js';
import { hashToken } from '../../../../../src/channels/http/session-auth.js';

const session = { cookie: 'curia_session=sess' };

describe('books rules routes', () => {
  let app: FastifyInstance;
  afterEach(async () => app?.close());

  async function build(store: { get: () => Promise<unknown>; put: (y: unknown) => Promise<unknown> }) {
    app = Fastify();
    const sessions = new Map<string, number>([[hashToken('sess'), Date.now() + 60_000]]);
    app.addHook('onRequest', async req => {
      const m = /curia_session=([^;]+)/.exec(req.headers.cookie ?? '');
      (req as unknown as { cookies: Record<string, string> }).cookies = m ? { curia_session: m[1]! } : {};
    });
    await app.register(booksRulesRoutes, { logger: createSilentLogger(), store: store as never, webAppBootstrapSecret: 'boot', sessions });
  }

  it('need the owner signed in', async () => {
    await build({ get: async () => ({ yaml: '' }), put: async () => ({}) });
    expect((await app.inject({ method: 'GET', url: '/api/books/rules' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'PUT', url: '/api/books/rules', payload: { yaml: '' } })).statusCode).toBe(401);
  });

  it('reads the document, never cached', async () => {
    await build({ get: async () => ({ yaml: 'accounts: []', updatedAt: '2026-12-22T00:00:00.000Z' }), put: async () => ({}) });
    const res = await app.inject({ method: 'GET', url: '/api/books/rules', headers: session });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({ yaml: 'accounts: []', updatedAt: '2026-12-22T00:00:00.000Z' });
  });

  it('saves a document and answers with when', async () => {
    const seen: unknown[] = [];
    await build({ get: async () => ({}), put: async y => { seen.push(y); return { updatedAt: '2026-12-22T01:00:00.000Z' }; } });
    const res = await app.inject({ method: 'PUT', url: '/api/books/rules', headers: session, payload: { yaml: 'accounts: []' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, updatedAt: '2026-12-22T01:00:00.000Z' });
    expect(seen).toEqual(['accounts: []']);
  });

  it('answers 400 with the reason when the document is refused, and 500 without detail for anything else', async () => {
    await build({ get: async () => ({}), put: async () => { throw new BooksRulesError('Unknown section "acounts"'); } });
    const bad = await app.inject({ method: 'PUT', url: '/api/books/rules', headers: session, payload: { yaml: 'acounts: []' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: 'Unknown section "acounts"' });
    await app.close();
    await build({ get: async () => { throw new Error('connection string postgres://secret'); }, put: async () => { throw new Error('boom'); } });
    const broken = await app.inject({ method: 'GET', url: '/api/books/rules', headers: session });
    expect(broken.statusCode).toBe(500);
    expect(broken.json()).toEqual({ error: 'Internal error' });
  });
});
