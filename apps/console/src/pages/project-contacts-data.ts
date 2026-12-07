// Data access for the Contacts tab and the organization review: the owner-only routes in
// src/channels/http/routes/project-contacts.ts.
import { apiFetch } from '../api.js';
import { ventureCaller, type VentureLoad, type VentureNode } from './venture-data.js';

export const CONTACT_ROLES = ['client', 'prospect', 'partner', 'investor', 'advisor', 'vendor', 'team'] as const;
export type ContactRole = (typeof CONTACT_ROLES)[number];

export interface ProjectContact {
  contactId: string; name: string; organization: string | null; email: string | null;
  role: ContactRole | null; source: 'manual' | 'domain';
}
export interface PickableContact { id: string; displayName: string; organization: string | null; primaryEmail: string | null; kind: string }
export interface DomainRow {
  domain: string; people: number; names: string[];
  suggestedName: string | null; suggestedFrom: 'website' | 'model' | 'address' | null;
  organization: string | null; projectId: string | null; reviewed: boolean;
}
export interface DomainDecision { domain: string; organization: string; projectId: string | null }

export function createProjectContactsClient(f: Parameters<typeof ventureCaller>[0] = apiFetch) {
  const { call, load } = ventureCaller(f);
  const of = (nodeId: string) => `/api/ventures/nodes/${encodeURIComponent(nodeId)}/contacts`;
  const one = (nodeId: string, contactId: string) => `${of(nodeId)}/${encodeURIComponent(contactId)}`;
  const nodes = () => call<{ nodes: VentureNode[] }>('/api/ventures/nodes?includeArchived=1');
  return {
    loadProject: (nodeId: string): Promise<VentureLoad<{ contacts: ProjectContact[]; everyone: PickableContact[]; nodes: VentureNode[] }>> =>
      load('this project’s contacts', async () => {
        const [mine, all, tree] = await Promise.all([
          call<{ contacts: ProjectContact[] }>(of(nodeId)),
          call<{ contacts: PickableContact[] }>('/api/contacts'),
          nodes(),
        ]);
        return { contacts: mine.contacts, everyone: all.contacts.filter(c => c.kind === 'person'), nodes: tree.nodes };
      }),
    add: (nodeId: string, contactId: string) => call<{ ok: true }>(of(nodeId), 'POST', { contactId }),
    setRole: (nodeId: string, contactId: string, role: ContactRole | null) => call<{ ok: true }>(one(nodeId, contactId), 'PATCH', { role }),
    remove: (nodeId: string, contactId: string) => call<{ ok: true }>(one(nodeId, contactId), 'DELETE'),
    loadDomains: (): Promise<VentureLoad<{ domains: DomainRow[]; nodes: VentureNode[] }>> =>
      load('the organizations', async () => {
        const [found, tree] = await Promise.all([call<{ domains: DomainRow[] }>('/api/contacts/organizations'), nodes()]);
        return { domains: found.domains, nodes: tree.nodes };
      }),
    suggest: () => call<{ suggested: number; remaining: number }>('/api/contacts/organizations/suggest', 'POST', {}),
    apply: (rows: DomainDecision[]) => call<{ named: number; assigned: number }>('/api/contacts/organizations/apply', 'POST', { rows }),
  };
}

export type ProjectContactsClient = ReturnType<typeof createProjectContactsClient>;
export const projectContactsClient = createProjectContactsClient();
