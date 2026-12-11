// A graph node limited to named agents (ADR-107), on real Postgres: the search filter and the entity-context queries.
// The in-memory rules are in tests/unit/memory/knowledge-graph.audience.test.ts.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { KnowledgeGraphStore } from '../../src/memory/knowledge-graph.js';
import { EmbeddingService } from '../../src/memory/embedding.js';
import { withGraphViewer } from '../../src/memory/graph-viewer.js';
import { EntityContextAssembler } from '../../src/entity-context/assembler.js';
import { createSilentLogger } from '../../src/logger.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;

describeIf('limited graph nodes (ADR-107)', () => {
  const logger = createSilentLogger();
  const runId = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const PM = 'project-manager';
  const OTHER = 'research-analyst';
  let pool: pg.Pool;
  let store: KnowledgeGraphStore;
  const created: string[] = [];
  let project: string;
  let person: string;
  let fact: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    store = KnowledgeGraphStore.createWithPostgres(pool as never, EmbeddingService.createForTesting(), logger);
    const mk = async (type: 'project' | 'person' | 'fact', label: string) => {
      const node = await store.createNode({ type, label: `${label} ${runId}`, properties: {}, source: 'test' });
      created.push(node.id);
      return node.id;
    };
    project = await mk('project', 'Moonray Foods');
    person = await mk('person', 'Dana Wu');
    fact = await mk('fact', 'Plans a second kitchen');
    await store.createEdge({ sourceNodeId: project, targetNodeId: fact, type: 'relates_to', properties: {}, source: 'test' });
    await store.createEdge({ sourceNodeId: person, targetNodeId: project, type: 'works_on', properties: {}, source: 'test' });
    await store.setAudience(project, [PM]);
  });

  afterAll(async () => {
    try {
      await pool.query('DELETE FROM kg_edges WHERE source_node_id = ANY($1) OR target_node_id = ANY($1)', [created]);
      await pool.query('UPDATE kg_nodes SET audience = NULL WHERE id = ANY($1)', [created]);
      await pool.query('DELETE FROM kg_nodes WHERE id = ANY($1)', [created]);
    } finally {
      await pool.end();
    }
  });

  it('stores the audience on the node and on the facts hanging off it', async () => {
    const { rows } = await pool.query<{ id: string; audience: string[] | null }>('SELECT id, audience FROM kg_nodes WHERE id = ANY($1)', [[project, fact, person]]);
    const by = Object.fromEntries(rows.map(r => [r.id, r.audience]));
    expect(by[project]).toEqual([PM]);
    expect(by[fact]).toEqual([PM]);
    expect(by[person]).toBeNull();
  });

  it('keeps a limited node out of another agent\'s semantic search, and lets the agent named find it', async () => {
    const label = `Moonray Foods ${runId}`;
    const ids = async (agent: string | null | undefined) => {
      const run = () => store.semanticSearch(label, { limit: 50 });
      return (agent === undefined ? await run() : await withGraphViewer(agent, run)).map(r => r.node.id);
    };
    expect(await ids(OTHER)).not.toContain(project);
    expect(await ids(OTHER)).not.toContain(fact);
    expect(await ids(null)).not.toContain(project);
    expect(await ids(PM)).toContain(project);
    expect(await ids(undefined)).toContain(project);   // internal code
  });

  it('hides it from node, label and edge reads', async () => {
    await withGraphViewer(OTHER, async () => {
      expect(await store.getNode(project)).toBeUndefined();
      expect(await store.findNodesByLabel(`Moonray Foods ${runId}`)).toEqual([]);
      expect(await store.getEdgesForNode(person)).toEqual([]);
      expect(await store.getConnectedFacts(project)).toEqual([]);
    });
    await withGraphViewer(PM, async () => {
      expect((await store.getEdgesForNode(person)).length).toBe(1);
      expect((await store.getConnectedFacts(project)).map(n => n.id)).toEqual([fact]);
    });
  });

  it('leaves the relationships and facts out of what another agent is told about a person', async () => {
    const assembler = new EntityContextAssembler(pool as never, logger);
    const related = async (agent: string | undefined) => {
      const run = async () => (await assembler.assembleMany([person], { includeRelationships: true })).entities[0]?.relationships.map(r => r.relatedEntityLabel) ?? [];
      return agent === undefined ? run() : withGraphViewer(agent, run);
    };
    expect(await related(OTHER)).toEqual([]);
    expect(await related(PM)).toContain(`Moonray Foods ${runId}`);
    expect(await related(undefined)).toContain(`Moonray Foods ${runId}`);
  });

  it('does not serve one reader\'s cached context to another', async () => {
    const assembler = new EntityContextAssembler(pool as never, logger);
    const labels = async (agent?: string) => {
      const run = async () => (await assembler.assembleMany([person], { includeRelationships: true })).entities[0]?.relationships.map(r => r.relatedEntityLabel) ?? [];
      return agent === undefined ? run() : withGraphViewer(agent, run);
    };
    expect(await labels()).toContain(`Moonray Foods ${runId}`);   // internal code fills the cache
    expect(await labels(OTHER)).toEqual([]);                       // another agent still does not see it
    expect(await labels()).toContain(`Moonray Foods ${runId}`);
  });

  it('refuses an entity context for a hidden node itself', async () => {
    const assembler = new EntityContextAssembler(pool as never, logger);
    const result = await withGraphViewer(OTHER, () => assembler.assembleMany([project], { includeRelationships: true }));
    expect(result.entities).toEqual([]);
  });
});
