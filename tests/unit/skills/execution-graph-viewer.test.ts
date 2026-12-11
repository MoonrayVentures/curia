// A tool run for an agent reads and writes the knowledge graph as that agent (ADR-107): the layer binds the calling
// agent around the handler, so a tool that uses ctx.entityMemory cannot skip the check.
import { describe, it, expect } from 'vitest';
import { ExecutionLayer } from '../../../src/skills/execution.js';
import { ToolRegistry } from '../../../src/skills/registry.js';
import { EntityMemory } from '../../../src/memory/entity-memory.js';
import { KnowledgeGraphStore } from '../../../src/memory/knowledge-graph.js';
import { EmbeddingService } from '../../../src/memory/embedding.js';
import { MemoryValidator } from '../../../src/memory/validation.js';
import { createSilentLogger } from '../../../src/logger.js';
import type { ToolManifest, ToolContext } from '../../../src/skills/types.js';

const manifest: ToolManifest = {
  name: 'graph-reader', description: 'reads the graph', version: '1.0.0', sensitivity: 'normal', action_risk: 'none',
  inputs: { query: 'string' }, outputs: { found: 'string' }, permissions: [], secrets: [], timeout: 5000, capabilities: ['entityMemory'],
};

async function setup() {
  const logger = createSilentLogger();
  const embeddings = EmbeddingService.createForTesting();
  const store = KnowledgeGraphStore.createInMemory(embeddings);
  const memory = new EntityMemory(store, new MemoryValidator(store, embeddings), embeddings, logger);
  const { entity: project } = await memory.createEntity({ type: 'project', label: 'Moonray Foods', properties: {}, source: 'test' });
  const { entity: person } = await memory.createEntity({ type: 'person', label: 'Dana Wu', properties: {}, source: 'test' });
  await memory.link(person.id, project.id, 'works_on', {}, 'test');
  await store.setAudience(project.id, ['project-manager']);

  const registry = new ToolRegistry();
  registry.register(manifest, {
    execute: async (ctx: ToolContext) => {
      const names = (await ctx.entityMemory!.findEntities(String(ctx.input.query))).map(n => n.label);
      const search = (await ctx.entityMemory!.search('Moonray Foods', { limit: 5 })).map(r => r.node.label);
      const edges = (await ctx.entityMemory!.findEdges(person.id)).length;
      return { success: true, data: JSON.stringify({ names, search, edges }) };
    },
  });
  const layer = new ExecutionLayer(registry, logger, { entityMemory: memory });
  const read = async (agentId?: string) => {
    const result = await layer.invoke('graph-reader', { query: 'Moonray Foods' }, undefined, agentId ? { agentId } : undefined);
    if (!result.success) throw new Error(`tool failed: ${JSON.stringify(result)}`);
    return JSON.parse(String(result.data)) as { names: string[]; search: string[]; edges: number };
  };
  return { read, memory, project };
}

describe('graph access in a tool run (ADR-107)', () => {
  it('shows a limited node to the agent named', async () => {
    const { read } = await setup();
    const seen = await read('project-manager');
    expect(seen.names).toEqual(['Moonray Foods']);
    expect(seen.search).toContain('Moonray Foods');
    expect(seen.edges).toBe(1);
  });

  it('hides it, and the edge to it, from another agent', async () => {
    const { read } = await setup();
    const seen = await read('research-analyst');
    expect(seen).toEqual({ names: [], search: expect.not.arrayContaining(['Moonray Foods']), edges: 0 });
  });

  it('hides it from a run with no agent id', async () => {
    const { read } = await setup();
    expect((await read()).names).toEqual([]);
  });

  it('leaves internal code unfiltered', async () => {
    const { memory } = await setup();
    expect((await memory.findEntities('Moonray Foods')).map(n => n.label)).toEqual(['Moonray Foods']);
  });
});
