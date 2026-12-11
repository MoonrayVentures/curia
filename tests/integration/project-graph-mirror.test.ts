// Every project in the knowledge graph, and who may see it (ADR-109): a node with its purpose line and its parent, limited to
// the agents the owner chose, and following renames, moves and a changed list. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import pino from 'pino';
import { ContactService } from '../../src/contacts/contact-service.js';
import { ProjectGraphMirror } from '../../src/project-contacts/graph-mirror.js';
import { ProjectGraphAgents } from '../../src/ventures/graph-agents.js';
import { EmbeddingService } from '../../src/memory/embedding.js';
import { EntityMemory } from '../../src/memory/entity-memory.js';
import { KnowledgeGraphStore } from '../../src/memory/knowledge-graph.js';
import { withGraphViewer } from '../../src/memory/graph-viewer.js';
import { MemoryValidator } from '../../src/memory/validation.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const READERS = ['contacts', 'coordinator', 'project-manager'];

describeIf('projects in the knowledge graph (integration)', () => {
  let pool: pg.Pool;
  let store: KnowledgeGraphStore;
  let mirror: ProjectGraphMirror;
  let access: ProjectGraphAgents;
  let parent: string;
  let child: string;

  const wipe = async () => {
    await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'pgm-%'`);
    await pool.query(`DELETE FROM kg_edges WHERE source_node_id IN (SELECT id FROM kg_nodes WHERE label LIKE 'pgm-%')
                        OR target_node_id IN (SELECT id FROM kg_nodes WHERE label LIKE 'pgm-%')`);
    await pool.query(`DELETE FROM kg_nodes WHERE label LIKE 'pgm-%'`);
  };
  const nodeOf = async (id: string) => (await pool.query<{ kg_node_id: string }>('SELECT kg_node_id FROM venture_nodes WHERE id = $1', [id])).rows[0]!.kg_node_id;
  const seenBy = async (agent: string | null, id: string) => withGraphViewer(agent, async () => (await store.getNode(id)) !== undefined);

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    const logger = pino({ level: 'silent' });
    const embeddings = EmbeddingService.createForTesting();
    store = KnowledgeGraphStore.createWithPostgres(pool, embeddings, logger);
    const memory = new EntityMemory(store, new MemoryValidator(store, embeddings), embeddings, logger);
    const contacts = ContactService.createWithPostgres(pool, memory, logger);
    mirror = new ProjectGraphMirror(pool, memory, contacts, logger);
    access = new ProjectGraphAgents(pool);
  });
  afterAll(async () => { try { await wipe(); } finally { await pool.end(); } });
  beforeEach(async () => {
    await wipe();
    parent = (await pool.query<{ id: string }>(`INSERT INTO venture_nodes (name, kind) VALUES ('pgm-parent', 'company') RETURNING id`)).rows[0]!.id;
    child = (await pool.query<{ id: string }>(`INSERT INTO venture_nodes (name, parent_id) VALUES ('pgm-child', $1) RETURNING id`, [parent])).rows[0]!.id;
  });

  it('puts every project in the graph with its place and purpose, visible to the Project Manager only', async () => {
    await pool.query(`INSERT INTO venture_vision_versions (node_id, version, status, content, adopted_at) VALUES ($1, 1, 'current', $2, now())`,
      [child, JSON.stringify({ coreFocus: { purpose: 'Coffee for everyone', niche: '' } })]);
    await mirror.sync();
    const node = await store.getNode(await nodeOf(child));
    expect(node).toMatchObject({ type: 'project', label: 'pgm-child', audience: ['project-manager'], properties: { purpose: 'Coffee for everyone', projectKind: 'business' } });
    const tree = await pool.query(`SELECT 1 FROM kg_edges WHERE source_node_id = $1 AND target_node_id = $2 AND type = 'belongs_to' AND archived_at IS NULL`, [await nodeOf(child), await nodeOf(parent)]);
    expect(tree.rowCount).toBe(1);
    expect(await seenBy('project-manager', node!.id)).toBe(true);
    expect(await seenBy('contacts', node!.id)).toBe(false);
    expect(await seenBy('coordinator', node!.id)).toBe(false);
    expect(await seenBy(null, node!.id)).toBe(false);
    // Internal code, with no agent in the way, sees it.
    expect(await store.getNode(node!.id)).toBeDefined();
  });

  it('follows the owner\'s list, and takes a project back when an agent is removed', async () => {
    await mirror.sync();
    const id = await nodeOf(child);
    expect(await access.set(child, ['contacts', 'project-manager', 'contacts'], READERS)).toEqual(['contacts', 'project-manager']);
    await mirror.sync();
    expect(await seenBy('contacts', id)).toBe(true);
    expect(await seenBy('coordinator', id)).toBe(false);
    await access.set(child, ['project-manager'], READERS);
    await mirror.sync();
    expect(await seenBy('contacts', id)).toBe(false);
    await access.set(child, [], READERS);
    await mirror.sync();
    expect(await seenBy('project-manager', id)).toBe(false);
  });

  it('limits a project node that already existed and was open to every agent', async () => {
    const open = await store.upsertNode({ type: 'project', label: 'pgm-child', properties: {}, source: 'test', confidence: 1, sensitivity: 'internal', decayClass: 'permanent' });
    expect(open.node.audience ?? null).toBeNull();
    await mirror.sync();
    expect(await nodeOf(child)).toBe(open.node.id);
    expect(await seenBy('contacts', open.node.id)).toBe(false);
  });

  it('follows a rename and a move, and drops a purpose that was cleared', async () => {
    await pool.query(`INSERT INTO venture_vision_versions (node_id, version, status, content, adopted_at) VALUES ($1, 1, 'current', $2, now())`, [child, JSON.stringify({ coreFocus: { purpose: 'Old words' } })]);
    await mirror.sync();
    const other = (await pool.query<{ id: string }>(`INSERT INTO venture_nodes (name) VALUES ('pgm-other') RETURNING id`)).rows[0]!.id;
    await pool.query(`UPDATE venture_nodes SET name = 'pgm-renamed', parent_id = $2 WHERE id = $1`, [child, other]);
    // An adopted version never changes: a newer one is adopted and the old one superseded.
    await pool.query(`UPDATE venture_vision_versions SET status = 'superseded' WHERE node_id = $1`, [child]);
    await pool.query(`INSERT INTO venture_vision_versions (node_id, version, status, content, adopted_at) VALUES ($1, 2, 'current', $2, now())`, [child, JSON.stringify({ coreFocus: { purpose: '' } })]);
    await mirror.sync();
    const node = await store.getNode(await nodeOf(child));
    expect(node?.label).toBe('pgm-renamed');
    expect(node?.properties).not.toHaveProperty('purpose');
    const edges = await pool.query<{ parent: string }>(`SELECT target_node_id AS parent FROM kg_edges WHERE source_node_id = $1 AND type = 'belongs_to' AND archived_at IS NULL`, [node!.id]);
    expect(edges.rows.map(r => r.parent)).toEqual([await nodeOf(other)]);
  });

  it('refuses names that cannot read the graph, and a project that does not exist', async () => {
    await expect(access.set(child, ['email-composer'], READERS)).rejects.toThrow(/cannot read the knowledge graph/);
    await expect(access.set(child, 'contacts', READERS)).rejects.toThrow(/list/);
    await expect(access.set('11111111-1111-4111-8111-111111111111', [], READERS)).rejects.toMatchObject({ kind: 'not_found' });
  });
});
