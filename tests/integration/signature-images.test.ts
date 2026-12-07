// Signature images: only the signed-in owner adds one, only real image data is kept, and anyone
// with the address can load it, which is what a mail client does.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { identityRoutes } from '../../src/channels/http/routes/identity.js';
import type { OfficeIdentityService } from '../../src/identity/service.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-bootstrap-secret';
const GIF = Buffer.from('GIF89a-signature-image-test');

describeIf('signature images (integration)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    app = Fastify();
    await app.register(cookie);
    await app.register(identityRoutes, {
      identityService: {} as unknown as OfficeIdentityService,
      webAppBootstrapSecret: SECRET,
      sessions: new Map(),
      pool,
    });
  });
  afterAll(async () => { await app.close(); await pool.end(); });

  const upload = (data: Buffer, headers: Record<string, string> = { 'x-web-bootstrap-secret': SECRET }) =>
    app.inject({ method: 'POST', url: '/api/identity/signature-image', headers, payload: { data: data.toString('base64') } });

  it('stores an image and serves it without auth', async () => {
    const saved = await upload(GIF);
    expect(saved.statusCode).toBe(200);
    const { path } = saved.json<{ path: string }>();
    expect(path).toMatch(/^\/signature-images\/[0-9a-f]{64}\.gif$/);
    expect((await upload(GIF)).json<{ path: string }>().path).toBe(path);

    const served = await app.inject({ method: 'GET', url: path });
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toBe('image/gif');
    expect(served.headers['cache-control']).toContain('immutable');
    expect(served.rawPayload.equals(GIF)).toBe(true);
  });

  it('refuses a stranger, a file that is not an image, and one over the limit', async () => {
    expect((await upload(GIF, {})).statusCode).toBe(401);
    expect((await upload(Buffer.from('<svg onload=alert(1)>'))).statusCode).toBe(400);
    expect((await upload(Buffer.concat([GIF, Buffer.alloc(2 * 1024 * 1024)]))).statusCode).toBe(400);
  });

  it('finds nothing at an unknown or malformed address', async () => {
    for (const url of [`/signature-images/${'0'.repeat(64)}.gif`, '/signature-images/nope.gif', '/signature-images/..%2Fsecret']) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
    }
  });
});
