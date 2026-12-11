// graph-viewer.ts — who is reading the knowledge graph right now (ADR-107).
//
// A tool call made for an agent runs inside `withGraphViewer(agentId, ...)`. Every graph read and write checks the viewer, so
// a tool cannot forget to. Code that runs outside any viewer (the dream engine, merging, the contact mirror, the owner's
// own graph view) sees everything. A viewer with no agent id (scheduler, an approval re-run) sees only nodes that are not
// limited to named agents.

import { AsyncLocalStorage } from 'node:async_hooks';

export interface GraphViewer { agentId: string | null }

const storage = new AsyncLocalStorage<GraphViewer>();

export function withGraphViewer<T>(agentId: string | null | undefined, fn: () => T): T {
  return storage.run({ agentId: agentId ?? null }, fn);
}

/** The agent reading right now, or undefined outside any agent call (internal code: sees everything). */
export function currentGraphViewer(): GraphViewer | undefined {
  return storage.getStore();
}

/** True when the viewer may see a node limited to `audience` (null or undefined: anyone). */
export function canSee(audience: readonly string[] | null | undefined, viewer: GraphViewer | undefined = currentGraphViewer()): boolean {
  if (!viewer || audience == null) return true;
  return viewer.agentId !== null && audience.includes(viewer.agentId);
}
