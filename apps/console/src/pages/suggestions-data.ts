// Data access for Projects → Suggested to-dos: the owner-only routes in src/channels/http/routes/ventures-suggestions.ts.
import { apiFetch } from '../api.js';
import { ventureCaller, type VentureLoad, type VentureNode } from './venture-data.js';

export interface Suggestion {
  number: number; mailbox: string | null; projectId: string | null; title: string; reason: string; dueOn: string | null;
  fromAddress: string; subject: string;
}
export interface SuggestionMailbox {
  id: string; name: string; address: string | null; ownerKind: 'principal' | 'agent'; suggestTodos: boolean; problem: string | null;
}
export interface SuggestionsData { suggestions: Suggestion[]; mailboxes: SuggestionMailbox[]; nodes: VentureNode[] }
export interface Approval { projectId: string | null; title: string; dueOn: string | null }

export function createSuggestionsClient(f: Parameters<typeof ventureCaller>[0] = apiFetch) {
  const { call, load } = ventureCaller(f);
  const base = '/api/ventures/suggestions';
  return {
    load: (): Promise<VentureLoad<SuggestionsData>> =>
      load<SuggestionsData>('the suggested to-dos', async () => {
        const [found, tree] = await Promise.all([
          call<{ suggestions: Suggestion[]; mailboxes: SuggestionMailbox[] }>(base),
          call<{ nodes: VentureNode[] }>('/api/ventures/nodes'),
        ]);
        return { ...found, nodes: tree.nodes };
      }),
    add: (number: number, approval: Approval) => call<{ ok: true }>(`${base}/${number}/add`, 'POST', approval),
    dismiss: (number: number) => call<{ ok: true }>(`${base}/${number}/dismiss`, 'POST', {}),
    setMailbox: (id: string, suggestTodos: boolean) =>
      call<{ ok: true }>(`${base}/mailboxes/${encodeURIComponent(id)}`, 'PATCH', { suggestTodos }),
  };
}

export type SuggestionsClient = ReturnType<typeof createSuggestionsClient>;
export const suggestionsClient = createSuggestionsClient();
