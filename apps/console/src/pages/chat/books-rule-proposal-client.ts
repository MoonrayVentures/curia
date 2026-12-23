// The owner-only /api/books/rule-proposals routes: changes to the books rules the assistant proposed in this chat,
// waiting for a yes (ADR-109).

import { apiFetch } from '../../api.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type Json = null | string | number | boolean | Json[] | { [key: string]: Json };

export interface BooksRuleChange {
  op: 'set' | 'add' | 'remove';
  path: string[];
  /** The value to set or add, or the entry to remove; null when a remove deletes the key itself. */
  value: Json;
  /** What was at the path when this was proposed; null when there was nothing. */
  was: Json;
}
export interface BooksRuleProposal { id: string; changes: BooksRuleChange[]; expiresAt: string }
export interface BooksRulesApplied { changes: number }

export function createBooksRuleProposalClient(f: Fetcher = apiFetch) {
  async function call<T>(path: string, body?: unknown): Promise<T> {
    const res = await f(path, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) {
      const reply = (await res.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(typeof reply?.error === 'string' ? reply.error : 'Something went wrong.');
    }
    return (await res.json()) as T;
  }
  const one = (id: string) => `/api/books/rule-proposals/${encodeURIComponent(id)}`;
  return {
    pending: async (conversationId: string) =>
      (await call<{ proposal: BooksRuleProposal | null }>(`/api/books/rule-proposals?conversationId=${encodeURIComponent(conversationId)}`)).proposal ?? null,
    apply: (id: string, conversationId: string) => call<BooksRulesApplied>(`${one(id)}/apply`, { conversationId }),
    discard: async (id: string, conversationId: string) => { await call(`${one(id)}/discard`, { conversationId }); },
  };
}

export const booksRuleProposalClient = createBooksRuleProposalClient();
