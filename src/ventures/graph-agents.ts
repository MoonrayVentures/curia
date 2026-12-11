// graph-agents.ts — which agents may see each project's node in the knowledge graph (ADR-109).
//
// The owner picks them per project. The list is kept on the project; the graph mirror copies it onto the node, where
// the store enforces it (ADR-107). Only agents that can read the graph are offered: naming one that cannot would do nothing.

import type { DbPool } from '../db/connection.js';
import { isUuid } from '../util/uuid.js';
import { VentureError } from './venture-error.js';

export const MAX_GRAPH_AGENTS = 30;

export class ProjectGraphAgents {
  constructor(private readonly pool: Pick<DbPool, 'query'>) {}

  async get(nodeId: string): Promise<string[]> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const { rows } = await this.pool.query<{ graph_agents: string[] }>('SELECT graph_agents FROM venture_nodes WHERE id = $1', [nodeId]);
    if (!rows[0]) throw new VentureError('No such business', 'not_found');
    return rows[0].graph_agents;
  }

  /** Replaces the list. `allowed` is the agents that can read the graph; any other name is refused. An empty list means no agent. */
  async set(nodeId: string, agents: unknown, allowed: readonly string[]): Promise<string[]> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    if (!Array.isArray(agents) || agents.length > MAX_GRAPH_AGENTS || !agents.every(a => typeof a === 'string')) {
      throw new VentureError(`agents must be a list of at most ${MAX_GRAPH_AGENTS} agent names`);
    }
    const list = [...new Set(agents as string[])].sort();
    const unknown = list.filter(a => !allowed.includes(a));
    if (unknown.length > 0) throw new VentureError(`${unknown.join(', ')} cannot read the knowledge graph`);
    const done = await this.pool.query('UPDATE venture_nodes SET graph_agents = $2 WHERE id = $1', [nodeId, list]);
    if (!done.rowCount) throw new VentureError('No such business', 'not_found');
    return list;
  }
}
