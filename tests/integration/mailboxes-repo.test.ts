// Integration tests for MailboxesRepo — requires Postgres with migration 166 applied.
// Skips gracefully when DATABASE_URL is unset. The seeding tests live here too: files run in parallel and both clear the
// same tables, so separate files would deadlock.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import Fastify from 'fastify';
import { ventureMailboxRoutes, mailboxNameFor } from '../../src/channels/http/routes/ventures-mailboxes.js';
import { MailboxesRepo, MailboxError } from '../../src/mailboxes/mailboxes-repo.js';
import { seedMailboxes } from '../../src/mailboxes/seed.js';
import { createSilentLogger } from '../../src/logger.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;

describeIf('MailboxesRepo (integration)', () => {
  let pool: pg.Pool;
  let repo: MailboxesRepo;
  let projectA: string;
  let projectB: string;

  async function makeProject(name: string): Promise<string> {
    const { rows } = await pool.query<{ id: string }>('INSERT INTO venture_nodes (name) VALUES ($1) RETURNING id', [name]);
    return rows[0]!.id; // INSERT ... RETURNING
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    await pool.query('SELECT 1 FROM mailboxes LIMIT 0'); // fails loudly if migration 166 is not applied
    repo = new MailboxesRepo(pool);
  });
  afterAll(async () => {
    try {
      await pool.query('DELETE FROM mailboxes');
      await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'mbx-test-%'`);
    } finally {
      await pool.end();
    }
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM mailboxes');
    await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'mbx-test-%'`);
    projectA = await makeProject('mbx-test-a');
    projectB = await makeProject('mbx-test-b');
  });

  it('creates a principal mailbox that cannot send, and an agent mailbox that can', async () => {
    const mine = await repo.create({ name: 'personal', address: 'me@example.com', ownerKind: 'principal', grantSecretKey: 'k1' });
    expect(mine.canSend).toBe(false);
    const ea = await repo.create({ name: 'ea', address: 'ea@example.com', ownerKind: 'agent', grantSecretKey: 'k2', canSend: true });
    expect(ea.canSend).toBe(true);
  });

  it('refuses to make a principal mailbox sendable', async () => {
    await expect(
      repo.create({ name: 'personal', address: 'me@example.com', ownerKind: 'principal', grantSecretKey: 'k1', canSend: true }),
    ).rejects.toMatchObject({ code: 'invalid' });
    const mine = await repo.create({ name: 'personal', address: 'me@example.com', ownerKind: 'principal', grantSecretKey: 'k1' });
    await expect(repo.update(mine.id, { canSend: true })).rejects.toBeInstanceOf(MailboxError);
  });

  it('refuses a duplicate name or address', async () => {
    await repo.create({ name: 'ea', address: 'ea@example.com', ownerKind: 'agent', grantSecretKey: 'k' });
    await expect(repo.create({ name: 'ea', address: 'other@example.com', ownerKind: 'agent', grantSecretKey: 'k' })).rejects.toMatchObject({ code: 'conflict' });
    await expect(repo.create({ name: 'ea2', address: 'EA@example.com', ownerKind: 'agent', grantSecretKey: 'k' })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('links one mailbox to two projects, each with its own send mode', async () => {
    const ea = await repo.create({ name: 'ea', address: 'ea@example.com', ownerKind: 'agent', grantSecretKey: 'k', canSend: true });
    await repo.link(projectA, ea.id);
    const b = await repo.link(projectB, ea.id, { sendMode: 'ask' });
    expect(b.sendMode).toBe('ask');
    expect((await repo.linksForMailbox(ea.id)).map((l) => l.sendMode).sort()).toEqual(['ask', 'draft_only']);
    expect((await repo.linksForProject(projectA))[0]?.sendMode).toBe('draft_only');
  });

  it('refuses a send mode above draft_only on a mailbox that cannot send', async () => {
    const mine = await repo.create({ name: 'personal', address: 'me@example.com', ownerKind: 'principal', grantSecretKey: 'k' });
    await expect(repo.link(projectA, mine.id, { sendMode: 'auto' })).rejects.toMatchObject({ code: 'invalid' });
    await repo.link(projectA, mine.id);
    await expect(repo.setSendMode(projectA, mine.id, 'ask')).rejects.toMatchObject({ code: 'invalid' });
  });

  it('caps every link to draft_only when a mailbox loses the ability to send', async () => {
    const ea = await repo.create({ name: 'ea', address: 'ea@example.com', ownerKind: 'agent', grantSecretKey: 'k', canSend: true });
    await repo.link(projectA, ea.id, { sendMode: 'auto' });
    await repo.update(ea.id, { canSend: false });
    expect((await repo.linksForProject(projectA))[0]?.sendMode).toBe('draft_only');
  });

  it('lets a project watch the owner\'s mailbox and send from the EA mailbox', async () => {
    const mine = await repo.create({ name: 'personal', address: 'me@example.com', ownerKind: 'principal', grantSecretKey: 'k1' });
    const ea = await repo.create({ name: 'ea', address: 'ea@example.com', ownerKind: 'agent', grantSecretKey: 'k2', canSend: true });
    const link = await repo.link(projectA, mine.id, { replyFromMailboxId: ea.id, sendMode: 'ask' });
    expect(link.replyFromMailboxId).toBe(ea.id);
    expect(link.sendMode).toBe('ask');
    // Without the EA as sender the same mode is refused.
    await expect(repo.link(projectB, mine.id, { sendMode: 'ask' })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('refuses a reply-from mailbox that cannot send', async () => {
    const mine = await repo.create({ name: 'personal', address: 'me@example.com', ownerKind: 'principal', grantSecretKey: 'k1' });
    const other = await repo.create({ name: 'other', address: 'o@example.com', ownerKind: 'principal', grantSecretKey: 'k2' });
    await expect(repo.link(projectA, mine.id, { replyFromMailboxId: other.id })).rejects.toMatchObject({ code: 'invalid' });
    await expect(repo.link(projectA, mine.id, { replyFromMailboxId: '00000000-0000-0000-0000-000000000000' })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('lowers the mode when the reply-from mailbox is removed, and when it loses the ability to send', async () => {
    const mine = await repo.create({ name: 'personal', address: 'me@example.com', ownerKind: 'principal', grantSecretKey: 'k1' });
    const ea = await repo.create({ name: 'ea', address: 'ea@example.com', ownerKind: 'agent', grantSecretKey: 'k2', canSend: true });
    await repo.link(projectA, mine.id, { replyFromMailboxId: ea.id, sendMode: 'auto' });
    await repo.link(projectB, mine.id, { replyFromMailboxId: ea.id, sendMode: 'ask' });

    await repo.update(ea.id, { canSend: false });
    expect((await repo.linksForProject(projectA))[0]?.sendMode).toBe('draft_only');

    await repo.update(ea.id, { canSend: true });
    await repo.setSendMode(projectB, mine.id, 'ask');
    expect(await repo.delete(ea.id)).toBe(true);
    const b = (await repo.linksForProject(projectB))[0]!; // the link on the owner's mailbox survives
    expect(b.replyFromMailboxId).toBeNull();
    expect(b.sendMode).toBe('draft_only');
  });

  it('lowers the mode when the link is pointed back at a mailbox that cannot send', async () => {
    const mine = await repo.create({ name: 'personal', address: 'me@example.com', ownerKind: 'principal', grantSecretKey: 'k1' });
    const ea = await repo.create({ name: 'ea', address: 'ea@example.com', ownerKind: 'agent', grantSecretKey: 'k2', canSend: true });
    await repo.link(projectA, mine.id, { replyFromMailboxId: ea.id, sendMode: 'ask' });
    const back = await repo.setReplyFrom(projectA, mine.id, null);
    expect(back.replyFromMailboxId).toBeNull();
    expect(back.sendMode).toBe('draft_only');
  });

  it('lets the coordinator answer only in a mailbox that can send, and keeps such mailboxes out of triage', async () => {
    const mine = await repo.create({ name: 'personal', address: 'me@example.com', ownerKind: 'principal', grantSecretKey: 'k1' });
    const ea = await repo.create({ name: 'ea', address: 'ea@example.com', ownerKind: 'agent', grantSecretKey: 'k2', canSend: true });
    await repo.link(projectA, mine.id);
    await expect(repo.setInboundHandling(projectA, mine.id, 'conversational')).rejects.toMatchObject({ code: 'invalid' });
    await repo.link(projectA, ea.id, { inboundHandling: 'conversational' });
    expect((await repo.triageMailboxes()).map((m) => m.name)).toEqual(['personal']); // the EA's answering mailbox is not triaged
    // Another project that wants triage on the same mailbox puts it back.
    await repo.link(projectB, ea.id);
    expect((await repo.triageMailboxes()).map((m) => m.name)).toEqual(['ea', 'personal']);
  });

  it('returns a link to triage when its mailbox stops being able to send', async () => {
    const ea = await repo.create({ name: 'ea', address: 'ea@example.com', ownerKind: 'agent', grantSecretKey: 'k', canSend: true });
    await repo.link(projectA, ea.id, { inboundHandling: 'conversational' });
    await repo.update(ea.id, { canSend: false });
    expect((await repo.linksForProject(projectA))[0]?.inboundHandling).toBe('triage');
  });

  it('keeps at most one default project per mailbox', async () => {
    const ea = await repo.create({ name: 'ea', address: 'ea@example.com', ownerKind: 'agent', grantSecretKey: 'k' });
    await repo.link(projectA, ea.id, { isDefault: true });
    await repo.link(projectB, ea.id);
    await repo.setDefault(projectB, ea.id);
    const links = await repo.linksForMailbox(ea.id);
    expect(links.filter((l) => l.isDefault).map((l) => l.projectId)).toEqual([projectB]);
  });

  it('triages enabled mailboxes, including ones no project claims yet', async () => {
    const linked = await repo.create({ name: 'linked', address: 'l@example.com', ownerKind: 'principal', grantSecretKey: 'k' });
    await repo.create({ name: 'orphan', address: 'o@example.com', ownerKind: 'principal', grantSecretKey: 'k' });
    await repo.create({ name: 'off', address: 'x@example.com', ownerKind: 'principal', grantSecretKey: 'k', enabled: false });
    await repo.create({ name: 'quiet', address: 'q@example.com', ownerKind: 'principal', grantSecretKey: 'k', canTriage: false });
    await repo.link(projectA, linked.id);
    expect((await repo.triageMailboxes()).map((m) => m.name)).toEqual(['linked', 'orphan']);
  });

  it('allows mailboxes with no address yet', async () => {
    const a = await repo.create({ name: 'one', ownerKind: 'principal', grantSecretKey: 'k1' });
    const b = await repo.create({ name: 'two', address: null, ownerKind: 'principal', grantSecretKey: 'k2' });
    expect([a.address, b.address]).toEqual([null, null]);
  });

  it('removes links when a mailbox or a project is deleted, and does not inherit from a parent', async () => {
    const ea = await repo.create({ name: 'ea', address: 'ea@example.com', ownerKind: 'agent', grantSecretKey: 'k' });
    await repo.link(projectA, ea.id);
    const { rows } = await pool.query<{ id: string }>('INSERT INTO venture_nodes (name, parent_id) VALUES ($1, $2) RETURNING id', ['mbx-test-child', projectA]);
    expect(await repo.linksForProject(rows[0]!.id)).toEqual([]); // INSERT ... RETURNING; no inheritance
    expect(await repo.delete(ea.id)).toBe(true);
    expect(await repo.linksForProject(projectA)).toEqual([]);
  });

  it('reports a link to a project that does not exist', async () => {
    const ea = await repo.create({ name: 'ea', address: 'ea@example.com', ownerKind: 'agent', grantSecretKey: 'k' });
    await expect(repo.link('00000000-0000-0000-0000-000000000000', ea.id)).rejects.toMatchObject({ code: 'not_found' });
  });
});

describeIf('seedMailboxes (integration)', () => {
  let pool: pg.Pool;
  let repo: MailboxesRepo;
  const logger = createSilentLogger();

  const accounts = (...rows: Array<{ name: string; selfEmail: string; enabled?: boolean }>) => ({
    list: async () => rows.map((r) => ({ ...r, enabled: r.enabled ?? true, provider: 'nylas', createdAt: new Date(), createdBy: 't', updatedAt: new Date() })),
  });
  const vault = (values: Record<string, string>) => ({
    list: async () => Object.keys(values),
    get: async (name: string) => values[name] ?? null,
  });

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    await pool.query('SELECT 1 FROM mailboxes LIMIT 0');
    repo = new MailboxesRepo(pool);
  });
  afterAll(async () => {
    try {
      await pool.query('DELETE FROM mailboxes');
    } finally {
      await pool.end();
    }
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM mailboxes');
  });

  it('registers phone mailboxes that have a grant, the EA accounts, and the ceo-inbox grant', async () => {
    const result = await seedMailboxes({
      repo,
      logger,
      emailAccounts: accounts({ name: 'curia', selfEmail: 'ea@example.com' }),
      secrets: vault({
        phone_inbox_grant_personal: 'secret-grant-1',
        phone_inbox_address_personal: 'me@example.com',
        phone_inbox_grant_work_outlook: 'secret-grant-2',
        ceo_nylas_grant_id: 'secret-grant-3',
      }),
    });
    expect(result.created.sort()).toEqual(['ceo-inbox', 'curia', 'personal', 'work-outlook']);

    const personal = (await repo.getByName('personal'))!; // seeded above
    expect(personal).toMatchObject({ ownerKind: 'principal', address: 'me@example.com', grantSecretKey: 'phone_inbox_grant_personal', canTriage: true, canSend: false });
    expect(await repo.getByName('moonray')).toBeNull(); // no grant, so not registered
    expect((await repo.getByName('work-outlook'))!.grantSecretKey).toBe('phone_inbox_grant_work_outlook'); // seeded above
    expect((await repo.getByName('work-outlook'))!.address).toBeNull();
    expect(await repo.getByName('curia')).toMatchObject({ ownerKind: 'agent', canSend: true, canTriage: false, grantSecretKey: 'channel.email.curia.nylas_grant_id' });
    expect(await repo.getByName('ceo-inbox')).toMatchObject({ ownerKind: 'principal', canTriage: false, canSend: false, canDraft: true });
  });

  it('never stores a grant value', async () => {
    await seedMailboxes({ repo, logger, emailAccounts: accounts(), secrets: vault({ phone_inbox_grant_personal: 'secret-grant-1', ceo_nylas_grant_id: 'secret-grant-3' }) });
    const { rows } = await pool.query('SELECT * FROM mailboxes');
    expect(JSON.stringify(rows)).not.toContain('secret-grant');
  });

  it('is idempotent and leaves rows the owner changed alone', async () => {
    const deps = { repo, logger, emailAccounts: accounts(), secrets: vault({ phone_inbox_grant_personal: 'g' }) };
    expect((await seedMailboxes(deps)).created).toEqual(['personal']);
    await repo.update((await repo.getByName('personal'))!.id, { canTriage: false }); // seeded above
    expect((await seedMailboxes(deps)).created).toEqual([]);
    expect((await repo.getByName('personal'))!.canTriage).toBe(false);
  });

  it('skips an account whose address another mailbox already has, and carries on', async () => {
    const result = await seedMailboxes({
      repo,
      logger,
      emailAccounts: accounts({ name: 'curia', selfEmail: 'ME@example.com' }),
      secrets: vault({ phone_inbox_grant_personal: 'g', phone_inbox_address_personal: 'me@example.com', ceo_nylas_grant_id: 'g3' }),
    });
    expect(result.skipped).toEqual(['curia']);
    expect(result.created.sort()).toEqual(['ceo-inbox', 'personal']);
  });
});

describeIf('project mailbox routes (integration)', () => {
  let pool: pg.Pool;
  let repo: MailboxesRepo;
  let project: string;
  let vault: Map<string, string>;
  let nylasStatus = 200;
  let changes = 0;
  const secret = 'bootstrap-test-secret';
  const headers = { 'x-web-bootstrap-secret': secret };

  async function build() {
    const app = Fastify();
    await app.register(ventureMailboxRoutes, {
      logger: createSilentLogger(),
      mailboxes: repo,
      emailAccounts: { list: async () => [] },
      secrets: {
        list: async () => [...vault.keys()],
        get: async (name: string) => vault.get(name) ?? null,
        set: async (name: string, value: string) => void vault.set(name, value),
      },
      onChanged: async () => void (changes += 1),
      fetchImpl: (async () => new Response('{}', { status: nylasStatus })) as unknown as typeof fetch,
      webAppBootstrapSecret: secret,
      sessions: new Map() as never,
    });
    return app;
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    repo = new MailboxesRepo(pool);
  });
  afterAll(async () => {
    try {
      await pool.query('DELETE FROM mailboxes');
      await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'mbx-route-%'`);
    } finally {
      await pool.end();
    }
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM mailboxes');
    await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'mbx-route-%'`);
    const { rows } = await pool.query<{ id: string }>(`INSERT INTO venture_nodes (name) VALUES ('mbx-route-a') RETURNING id`);
    project = rows[0]!.id; // INSERT ... RETURNING
    vault = new Map([['nylas_api_key', 'k']]);
    nylasStatus = 200;
    changes = 0;
  });

  const connect = (app: Awaited<ReturnType<typeof build>>, address = 'me@example.com') =>
    app.inject({ method: 'POST', url: '/api/ventures/mailboxes', headers, payload: { address, grantId: 'grant-xyz', projectId: project } });

  it('refuses anyone without the owner’s secret', async () => {
    const app = await build();
    const res = await app.inject({ method: 'GET', url: `/api/ventures/nodes/${project}/mailboxes` });
    expect(res.statusCode).toBe(401);
  });

  it('connects a mailbox, links it, and never sends the grant or its key name back', async () => {
    const app = await build();
    expect((await connect(app)).statusCode).toBe(201);
    expect(vault.get(`mailbox.${mailboxNameFor('me@example.com')}.nylas_grant_id`)).toBe('grant-xyz');
    const res = await app.inject({ method: 'GET', url: `/api/ventures/nodes/${project}/mailboxes`, headers });
    expect(res.json().links).toMatchObject([{ sendMode: 'draft_only', inboundHandling: 'triage' }]);
    expect(res.json().mailboxes).toMatchObject([{ address: 'me@example.com', ownerKind: 'principal', canSend: false, connected: true }]);
    expect(res.body).not.toContain('grant-xyz');
    expect(res.body).not.toContain('nylas_grant_id');
    expect(changes).toBe(1);
  });

  it('saves nothing when Nylas refuses the grant', async () => {
    const app = await build();
    nylasStatus = 404;
    expect((await connect(app)).statusCode).toBe(400);
    expect(await repo.list()).toEqual([]);
    expect([...vault.keys()]).toEqual(['nylas_api_key']);
  });

  it('refuses an address already registered, and leaves its grant alone', async () => {
    const app = await build();
    await connect(app);
    expect((await connect(app, 'ME@example.com')).statusCode).toBe(409);
    expect(await repo.list()).toHaveLength(1);
  });

  it('undoes the mailbox when the project does not exist', async () => {
    const app = await build();
    const res = await app.inject({ method: 'POST', url: '/api/ventures/mailboxes', headers, payload: { address: 'x@example.com', grantId: 'g', projectId: '00000000-0000-0000-0000-000000000000' } });
    expect(res.statusCode).toBe(404);
    expect(await repo.list()).toEqual([]);
  });

  it('changes one setting at a time, with the rule’s words on a refusal', async () => {
    const app = await build();
    const mailboxId = (await connect(app)).json().mailboxId as string;
    const url = `/api/ventures/nodes/${project}/mailboxes/${mailboxId}`;
    const refused = await app.inject({ method: 'PATCH', url, headers, payload: { sendMode: 'auto' } });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toContain('cannot send');
    expect((await app.inject({ method: 'PATCH', url, headers, payload: { isDefault: true } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PATCH', url, headers, payload: { sendMode: 'ask', isDefault: false } })).statusCode).toBe(400);
    expect((await repo.linksForProject(project))[0]).toMatchObject({ isDefault: true, sendMode: 'draft_only' });
    expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(200);
    expect(await repo.linksForProject(project)).toEqual([]);
  });
});

