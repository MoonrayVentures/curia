// Integration tests for MailboxesRepo — requires Postgres with migration 165 applied.
// Skips gracefully when DATABASE_URL is unset.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import { MailboxesRepo, MailboxError } from '../../src/mailboxes/mailboxes-repo.js';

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
    await pool.query('SELECT 1 FROM mailboxes LIMIT 0'); // fails loudly if migration 165 is not applied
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
    expect((await repo.triageMailboxes()).map((m) => m.name)).toEqual(['personal']);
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

  it('triages only enabled mailboxes that are linked to a project', async () => {
    const linked = await repo.create({ name: 'linked', address: 'l@example.com', ownerKind: 'principal', grantSecretKey: 'k' });
    await repo.create({ name: 'orphan', address: 'o@example.com', ownerKind: 'principal', grantSecretKey: 'k' });
    const off = await repo.create({ name: 'off', address: 'x@example.com', ownerKind: 'principal', grantSecretKey: 'k', enabled: false });
    await repo.link(projectA, linked.id);
    await repo.link(projectA, off.id);
    expect((await repo.triageMailboxes()).map((m) => m.name)).toEqual(['linked']);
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
