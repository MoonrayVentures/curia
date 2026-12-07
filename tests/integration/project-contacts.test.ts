// Contacts on projects and the company-domain review: what applying a decision writes, what it leaves
// alone, who may call it, and that a contact merge keeps assignments.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import pino from 'pino';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { ContactService } from '../../src/contacts/contact-service.js';
import { projectContactRoutes } from '../../src/channels/http/routes/project-contacts.js';
import { ProjectContactsRepo } from '../../src/project-contacts/repo.js';
import { ProjectGraphMirror } from '../../src/project-contacts/graph-mirror.js';
import { EmbeddingService } from '../../src/memory/embedding.js';
import { EntityMemory } from '../../src/memory/entity-memory.js';
import { KnowledgeGraphStore } from '../../src/memory/knowledge-graph.js';
import { MemoryValidator } from '../../src/memory/validation.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const SECRET = 'test-bootstrap-secret';

describeIf('project contacts (integration)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let repo: ProjectContactsRepo;
  let one: string;
  let two: string;
  const people: Record<string, string> = {};

  const wipe = async () => {
    await pool.query(`DELETE FROM contacts WHERE display_name LIKE 'pc-%'`);
    await pool.query(`DELETE FROM contact_domains`);
    await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'pc-%'`);
  };
  const project = async (name: string) =>
    (await pool.query<{ id: string }>('INSERT INTO venture_nodes (name) VALUES ($1) RETURNING id', [name])).rows[0]!.id;
  const person = async (name: string, email: string, organization: string | null = null) =>
    (await pool.query<{ id: string }>(
      `INSERT INTO contacts (display_name, primary_email, organization) VALUES ($1, $2, $3) RETURNING id`, [name, email, organization])).rows[0]!.id;
  const organizationOf = async (id: string) =>
    (await pool.query<{ organization: string | null }>('SELECT organization FROM contacts WHERE id = $1', [id])).rows[0]!.organization;
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object, headers: Record<string, string> = { 'x-web-bootstrap-secret': SECRET }) =>
    app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    const contacts = ContactService.createWithPostgres(pool, undefined, pino({ level: 'silent' }));
    repo = new ProjectContactsRepo(pool, contacts);
    app = Fastify();
    await app.register(cookie);
    await app.register(projectContactRoutes, {
      logger: pino({ level: 'silent' }),
      repo,
      llm: { extract: async () => ({ ok: true, text: '[{"domain":"acme-pc.com","name":"Acme","sure":true}]' }) },
      homepage: async () => ({ title: 'Acme' }),
      webAppBootstrapSecret: SECRET,
      sessions: new Map(),
    });
  });
  afterAll(async () => {
    try { await wipe(); } finally { await app.close(); await pool.end(); }
  });
  beforeEach(async () => {
    await wipe();
    one = await project('pc-one');
    two = await project('pc-two');
    people['ann'] = await person('pc-ann', 'ann@acme-pc.com');
    people['bob'] = await person('pc-bob', 'bob@acme-pc.com', 'Bob’s own words');
    people['cat'] = await person('pc-cat', 'cat@gmail.com');
  });

  const mine = async () => (await repo.domains()).find(d => d.domain === 'acme-pc.com')!;

  it('lists company domains only, and names them on request', async () => {
    expect((await repo.domains()).map(d => d.domain)).not.toContain('gmail.com');
    expect(await mine()).toMatchObject({ people: 2, suggestedName: null, reviewed: false });
    expect((await call('POST', '/api/contacts/organizations/suggest', {})).statusCode).toBe(200);
    expect(await mine()).toMatchObject({ suggestedName: 'Acme', suggestedFrom: 'website' });
  });

  it('fills only empty organizations, assigns the project, and moves with a change', async () => {
    const first = await call('POST', '/api/contacts/organizations/apply', { rows: [{ domain: 'acme-pc.com', organization: 'Acme', projectId: one }] });
    expect(first.json()).toEqual({ named: 1, assigned: 2 });
    expect(await organizationOf(people['ann']!)).toBe('Acme');
    expect(await organizationOf(people['bob']!)).toBe('Bob’s own words');

    await repo.add(one, people['bob']!, 'client'); // by hand now: it stays when the domain moves
    await repo.apply([{ domain: 'acme-pc.com', organization: 'Acme Ltd', projectId: two }]);
    expect(await organizationOf(people['ann']!)).toBe('Acme Ltd');
    expect((await repo.forProject(one)).map(c => c.name)).toEqual(['pc-bob']);
    expect((await repo.forProject(two)).map(c => c.name)).toEqual(['pc-ann', 'pc-bob']);
  });

  it('adds, labels and removes a contact by hand', async () => {
    const url = `/api/ventures/nodes/${one}/contacts`;
    expect((await call('POST', url, { contactId: people['cat'] })).statusCode).toBe(200);
    expect((await call('PATCH', `${url}/${people['cat']}`, { role: 'advisor' })).statusCode).toBe(200);
    expect((await call('GET', url)).json().contacts).toMatchObject([{ name: 'pc-cat', role: 'advisor', source: 'manual' }]);
    expect((await call('PATCH', `${url}/${people['cat']}`, { role: 'owner' })).statusCode).toBe(400);
    await call('DELETE', `${url}/${people['cat']}`);
    expect((await call('GET', url)).json().contacts).toEqual([]);
  });

  it('keeps assignments when two contacts are merged', async () => {
    const contacts = ContactService.createWithPostgres(pool, undefined, pino({ level: 'silent' }));
    await repo.add(one, people['ann']!, 'client');
    await repo.add(one, people['cat']!, null);
    await repo.add(two, people['cat']!, 'investor');
    await contacts.mergeContacts(people['ann']!, people['cat']!);
    expect(await repo.forProject(one)).toMatchObject([{ contactId: people['ann'], role: 'client' }]);
    expect(await repo.forProject(two)).toMatchObject([{ contactId: people['ann'], role: 'investor' }]);
  });

  it('refuses a stranger and a domain no contact has', async () => {
    expect((await call('GET', '/api/contacts/organizations', undefined, {})).statusCode).toBe(401);
    expect((await call('POST', '/api/contacts/organizations/apply', { rows: [{ domain: 'nobody.com', organization: 'X', projectId: null }] })).statusCode).toBe(404);
    expect((await call('POST', `/api/ventures/nodes/${one}/contacts`, { contactId: '11111111-1111-4111-8111-111111111111' })).statusCode).toBe(404);
  });
});

describeIf('project contacts in the knowledge graph (integration)', () => {
  let pool: pg.Pool;
  let contacts: ContactService;
  let repo: ProjectContactsRepo;
  let memory: EntityMemory;
  let mirror: ProjectGraphMirror;
  let project: string;
  let ann: string;

  const wipe = async () => {
    await pool.query(`DELETE FROM contacts WHERE display_name LIKE 'pg-%'`);
    await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'pg-%'`);
    await pool.query(`DELETE FROM kg_edges WHERE source_node_id IN (SELECT id FROM kg_nodes WHERE label LIKE 'pg-%')
                        OR target_node_id IN (SELECT id FROM kg_nodes WHERE label LIKE 'pg-%')`);
    await pool.query(`DELETE FROM kg_nodes WHERE label LIKE 'pg-%'`);
  };
  /** The live edges on the contact's node. */
  const edges = async () => (await pool.query<{ type: string; role: string | null; label: string }>(
    `SELECT e.type, e.properties->>'role' AS role, t.label FROM contacts c
     JOIN kg_edges e ON e.source_node_id = c.kg_node_id AND e.archived_at IS NULL
     JOIN kg_nodes t ON t.id = e.target_node_id WHERE c.id = $1 ORDER BY e.type`, [ann])).rows;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    const logger = pino({ level: 'silent' });
    const embeddings = EmbeddingService.createForTesting();
    const store = KnowledgeGraphStore.createWithPostgres(pool, embeddings, logger);
    memory = new EntityMemory(store, new MemoryValidator(store, embeddings), embeddings, logger);
    contacts = ContactService.createWithPostgres(pool, memory, logger);
    repo = new ProjectContactsRepo(pool, contacts);
    mirror = new ProjectGraphMirror(pool, memory, contacts, logger);
  });
  afterAll(async () => {
    try { await wipe(); } finally { await pool.end(); }
  });
  beforeEach(async () => {
    await wipe();
    project = (await pool.query<{ id: string }>(`INSERT INTO venture_nodes (name) VALUES ('pg-project') RETURNING id`)).rows[0]!.id;
    // As an import leaves it: no graph node.
    ann = (await pool.query<{ id: string }>(`INSERT INTO contacts (display_name) VALUES ('pg-ann') RETURNING id`)).rows[0]!.id;
  });

  it('follows an assignment: added, role changed, project renamed, removed', async () => {
    await repo.add(project, ann, 'client');
    mirror.request();
    mirror.request();
    await mirror.idle();
    expect(await edges()).toEqual([{ type: 'relates_to', role: 'client', label: 'pg-project' }]);

    await repo.setRole(project, ann, 'advisor');
    await mirror.sync();
    expect(await edges()).toEqual([{ type: 'advises', role: 'advisor', label: 'pg-project' }]);

    await pool.query(`UPDATE venture_nodes SET name = 'pg-renamed' WHERE id = $1`, [project]);
    await mirror.sync();
    expect((await edges())[0]!.label).toBe('pg-renamed');

    await repo.remove(project, ann);
    await mirror.sync();
    expect(await edges()).toEqual([]);
  });

  it('leaves a relationship it did not write', async () => {
    await repo.add(project, ann, null);
    await mirror.sync();
    const { rows } = await pool.query<{ person: string; target: string }>(
      `SELECT c.kg_node_id AS person, v.kg_node_id AS target FROM contacts c, venture_nodes v WHERE c.id = $1 AND v.id = $2`, [ann, project]);
    await memory.upsertEdge(rows[0]!.person, rows[0]!.target, 'works_on', {}, 'conversation', 0.8);
    await repo.remove(project, ann);
    await mirror.sync();
    expect(await edges()).toEqual([{ type: 'works_on', role: null, label: 'pg-project' }]);
  });
});
