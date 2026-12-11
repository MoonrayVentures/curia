// Data access for a project's Agent access tab: the owner-only routes in src/channels/http/routes/ventures.ts (ADR-109).
import { apiFetch } from '../api.js';
import { ventureCaller, type VentureLoad, type VentureNode } from './venture-data.js';

export interface GraphReader { name: string; description: string }
export interface GraphAccess { agents: string[]; available: GraphReader[]; nodes: VentureNode[] }

export function createVentureGraphAccessClient(f: Parameters<typeof ventureCaller>[0] = apiFetch) {
  const { call, load } = ventureCaller(f);
  const of = (nodeId: string) => `/api/ventures/nodes/${encodeURIComponent(nodeId)}/graph-agents`;
  return {
    loadAccess: (nodeId: string): Promise<VentureLoad<GraphAccess>> =>
      load<GraphAccess>('which agents can see this project', async () => {
        const [found, tree] = await Promise.all([
          call<{ agents: string[]; available: GraphReader[] }>(of(nodeId)),
          call<{ nodes: VentureNode[] }>('/api/ventures/nodes?includeArchived=1'),
        ]);
        return { ...found, nodes: tree.nodes };
      }),
    save: (nodeId: string, agents: string[]) => call<{ agents: string[]; available: GraphReader[] }>(of(nodeId), 'PUT', { agents }),
  };
}

export type VentureGraphAccessClient = ReturnType<typeof createVentureGraphAccessClient>;
export const ventureGraphAccessClient = createVentureGraphAccessClient();
