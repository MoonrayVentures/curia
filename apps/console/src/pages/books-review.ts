// books-review.ts — small rules for the Books review page (BooksReviewPage.tsx), kept apart so they can be tested.

/** The part of GET /api/books/quickbooks-lists the page uses: account names as the poster looks them up. */
export interface QboAccountLists {
  connected: boolean;
  expenseAccounts: Array<{ id: string; name: string }>;
  paymentAccounts: Array<{ id: string; name: string }>;
}

/** Flags meaning QuickBooks already has an entry close to this row. */
const NEAR_MATCH = ['amount_differs', 'date_differs'];

/** QuickBooks' account names to offer in Category, or none when QuickBooks is not connected. */
export function accountNames(lists: QboAccountLists | null): string[] {
  if (!lists?.connected) return [];
  return [...lists.expenseAccounts, ...lists.paymentAccounts].map(a => a.name);
}

/** How many of these rows have a near match in QuickBooks, so sending them unreconciled would add a second entry. */
export function duplicateRisk(rows: Array<Record<string, unknown>>): number {
  return rows.filter(row => Array.isArray(row['flags']) && (row['flags'] as Array<{ kind?: unknown }>)
    .some(f => !!f && NEAR_MATCH.includes(String(f.kind)))).length;
}

/** The decision as the page shows it. */
export function decisionLabel(decision: string, unreconciled: string[] | null): string {
  return decision === 'approved' && unreconciled ? 'sent unreconciled' : decision;
}
