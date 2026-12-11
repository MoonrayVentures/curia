// A graph node limited to named agents (ADR-107): what an agent can and cannot see, find or change.
// In-memory backend; the Postgres filter is covered in tests/integration/kg-node-audience.test.ts.

import { describe, it, expect } from 'vitest';
import { KnowledgeGraphStore } from '../../../src/memory/knowledge-graph.js';
import { EmbeddingService } from '../../../src/memory/embedding.js';
import { canSee, withGraphViewer } from '../../../src/memory/graph-viewer.js';

const PM = 'project-manager';
const OTHER = 'research-analyst';

async function setup() {
  const store = KnowledgeGraphStore.createInMemory(EmbeddingService.createForTesting());
  const open = await store.createNode({ type: 'person', label: 'Dana Wu', properties: {}, source: 'test' });
  const secret = await store.createNode({ type: 'project', label: 'Moonray Foods', properties: {}, source: 'test' });
  const fact = await store.createNode({ type: 'fact', label: 'Plans a second kitchen', properties: {}, source: 'test' });
  await store.createEdge({ sourceNodeId: secret.id, targetNodeId: fact.id, type: 'relates_to', properties: {}, source: 'test' });
  const link = await store.createEdge({ sourceNodeId: open.id, targetNodeId: secret.id, type: 'works_on', properties: {}, source: 'test' });
  await store.setAudience(secret.id, [PM]);
  return { store, open, secret, fact, link };
}

describe('canSee', () => {
  it('anyone sees an unlimited node, internal code sees everything, and no agent id sees only unlimited nodes', () => {
    expect(canSee(null, { agentId: OTHER })).toBe(true);
    expect(canSee([PM], undefined)).toBe(true);
    expect(canSee([PM], { agentId: PM })).toBe(true);
    expect(canSee([PM], { agentId: OTHER })).toBe(false);
    expect(canSee([PM], { agentId: null })).toBe(false);
    expect(canSee(null, { agentId: null })).toBe(true);
  });
});

describe('a node limited to named agents', () => {
  it('limits the node and the facts already hanging off it', async () => {
    const { store, secret, fact } = await setup();
    expect((await store.getNode(secret.id))?.audience).toEqual([PM]);
    expect((await store.getNode(fact.id))?.audience).toEqual([PM]);
  });

  it('is invisible to another agent in every read', async () => {
    const { store, open, secret, fact } = await setup();
    await withGraphViewer(OTHER, async () => {
      expect(await store.getNode(secret.id)).toBeUndefined();
      expect(await store.getNode(fact.id)).toBeUndefined();
      expect(await store.findNodesByLabel('Moonray Foods')).toEqual([]);
      expect(await store.findNodesByType('project')).toEqual([]);
      expect(await store.getConnectedFacts(secret.id)).toEqual([]);
      expect(await store.getEdgesForNode(secret.id)).toEqual([]);
      expect(await store.getEdgesForNode(open.id)).toEqual([]);   // the edge to the hidden node is hidden too
      expect((await store.semanticSearch('Moonray Foods')).map(r => r.node.id)).not.toContain(secret.id);
      expect((await store.semanticSearch('second kitchen')).map(r => r.node.id)).not.toContain(fact.id);
      const walked = await store.traverse(open.id);
      expect(walked.nodes.map(n => n.id)).not.toContain(secret.id);
      expect(walked.edges).toEqual([]);
      expect(await store.traverse(secret.id)).toEqual({ nodes: [], edges: [] });
    });
  });

  it('is visible to the agent named, and to internal code', async () => {
    const { store, open, secret, fact, link } = await setup();
    await withGraphViewer(PM, async () => {
      expect((await store.getNode(secret.id))?.label).toBe('Moonray Foods');
      expect((await store.findNodesByLabel('moonray foods')).map(n => n.id)).toEqual([secret.id]);
      expect((await store.getConnectedFacts(secret.id)).map(n => n.id)).toEqual([fact.id]);
      expect((await store.getEdgesForNode(open.id)).map(e => e.id)).toEqual([link.id]);
      expect((await store.semanticSearch('Moonray Foods')).map(r => r.node.id)).toContain(secret.id);
    });
    expect((await store.getNode(secret.id))?.id).toBe(secret.id);
    expect((await store.getEdgesForNode(open.id)).map(e => e.id)).toEqual([link.id]);
  });

  it('is invisible to a call with no agent id, and unlimited nodes stay visible to everyone', async () => {
    const { store, open, secret } = await setup();
    await withGraphViewer(null, async () => {
      expect(await store.getNode(secret.id)).toBeUndefined();
      expect((await store.getNode(open.id))?.label).toBe('Dana Wu');
    });
    await withGraphViewer(OTHER, async () => expect((await store.getNode(open.id))?.label).toBe('Dana Wu'));
  });

  it('cannot be changed, linked, aliased, archived or deleted by another agent', async () => {
    const { store, open, secret } = await setup();
    await withGraphViewer(OTHER, async () => {
      await expect(store.updateNode(secret.id, { label: 'Renamed' })).rejects.toThrow(/not found/i);
      await expect(store.createEdge({ sourceNodeId: open.id, targetNodeId: secret.id, type: 'relates_to', properties: {}, source: 'x' })).rejects.toThrow(/not found/i);
      await expect(store.upsertEdge({ sourceNodeId: open.id, targetNodeId: secret.id, type: 'relates_to', properties: {}, source: 'x', confidence: 1 })).rejects.toThrow(/not found/i);
      expect(await store.addAlias(secret.id, 'mf')).toBe(false);
      expect(await store.anchorNode(secret.id)).toBe(false);
      await store.archiveNode(secret.id);
      await store.deleteNode(secret.id);
    });
    expect((await store.getNode(secret.id))?.label).toBe('Moonray Foods');
  });

  it('refuses a name it already holds without handing the node back or changing it', async () => {
    const { store, secret } = await setup();
    await withGraphViewer(OTHER, async () => {
      await expect(store.upsertNode({ type: 'project', label: 'moonray foods', properties: {}, source: 'x', confidence: 1 }))
        .rejects.toThrow(/not available to this agent/);
    });
    expect((await store.getNode(secret.id))?.temporal.confidence).toBeLessThan(1);
  });

  it('gives a fact stored on it the same audience, from any agent allowed to', async () => {
    const { store, secret } = await setup();
    const later = await store.createNode({ type: 'fact', label: 'Opens in spring', properties: {}, source: 'x' });
    await withGraphViewer(PM, async () => {
      await store.createEdge({ sourceNodeId: secret.id, targetNodeId: later.id, type: 'relates_to', properties: {}, source: 'x' });
    });
    expect((await store.getNode(later.id))?.audience).toEqual([PM]);
  });

  it('can only be limited or released by internal code, and releasing shows it again', async () => {
    const { store, secret, fact } = await setup();
    await withGraphViewer(PM, async () => {
      await expect(store.setAudience(secret.id, null)).rejects.toThrow(/owner/);
    });
    await store.setAudience(secret.id, null);
    await withGraphViewer(OTHER, async () => {
      expect((await store.getNode(secret.id))?.id).toBe(secret.id);
      expect((await store.getNode(fact.id))?.id).toBe(fact.id);
    });
  });
});
