// Data access for a project's Email tab: the owner-only routes in src/channels/http/routes/ventures-mailboxes.ts.
import { apiFetch } from '../api.js';
import { ventureCaller, type VentureLoad, type VentureNode } from './venture-data.js';

export type SendMode = 'draft_only' | 'ask' | 'auto';
export type InboundHandling = 'triage' | 'conversational';

export interface Mailbox {
  id: string; name: string; address: string | null; ownerKind: 'principal' | 'agent';
  canTriage: boolean; canSend: boolean; enabled: boolean; connected: boolean;
}
export interface MailboxLink {
  mailboxId: string; isDefault: boolean; inboundHandling: InboundHandling; replyFromMailboxId: string | null; sendMode: SendMode;
}
export interface ProjectMailboxes { links: MailboxLink[]; mailboxes: Mailbox[]; nodes: VentureNode[] }
export type LinkChange =
  | { sendMode: SendMode }
  | { replyFromMailboxId: string | null }
  | { inboundHandling: InboundHandling }
  | { isDefault: boolean };

export function createVentureMailboxesClient(f: Parameters<typeof ventureCaller>[0] = apiFetch) {
  const { call, load } = ventureCaller(f);
  const of = (nodeId: string) => `/api/ventures/nodes/${encodeURIComponent(nodeId)}/mailboxes`;
  const one = (nodeId: string, mailboxId: string) => `${of(nodeId)}/${encodeURIComponent(mailboxId)}`;
  return {
    loadMailboxes: (nodeId: string): Promise<VentureLoad<ProjectMailboxes>> =>
      load<ProjectMailboxes>('this project’s mailboxes', async () => {
        const [found, tree] = await Promise.all([
          call<{ links: MailboxLink[]; mailboxes: Mailbox[] }>(of(nodeId)),
          call<{ nodes: VentureNode[] }>('/api/ventures/nodes?includeArchived=1'),
        ]);
        return { ...found, nodes: tree.nodes };
      }),
    link: (nodeId: string, mailboxId: string) => call<{ ok: true }>(of(nodeId), 'POST', { mailboxId }),
    change: (nodeId: string, mailboxId: string, change: LinkChange) => call<{ ok: true }>(one(nodeId, mailboxId), 'PATCH', change),
    unlink: (nodeId: string, mailboxId: string) => call<{ ok: true }>(one(nodeId, mailboxId), 'DELETE'),
    connect: (nodeId: string, address: string, grantId: string) =>
      call<{ mailboxId: string }>('/api/ventures/mailboxes', 'POST', { projectId: nodeId, address, grantId }),
  };
}

export type VentureMailboxesClient = ReturnType<typeof createVentureMailboxesClient>;
export const ventureMailboxesClient = createVentureMailboxesClient();
