import { describe, it, expect } from 'vitest';
import { accountNames, decisionLabel, duplicateRisk } from './books-review.js';

describe('books review rules', () => {
  it('offers QuickBooks\' expense, bank and card accounts, and nothing when not connected', () => {
    const lists = { connected: true, expenseAccounts: [{ id: '1', name: 'Office Expenses' }], paymentAccounts: [{ id: '2', name: 'RBC Chequing' }] };
    expect(accountNames(lists)).toEqual(['Office Expenses', 'RBC Chequing']);
    expect(accountNames({ ...lists, connected: false })).toEqual([]);
    expect(accountNames(null)).toEqual([]);
  });

  it('counts rows that would add a second entry next to one already in QuickBooks', () => {
    expect(duplicateRisk([
      { flags: [{ kind: 'amount_differs' }] },
      { flags: [{ kind: 'date_differs' }, { kind: 'large_amount' }] },
      { flags: [{ kind: 'needs_category' }] },
      { flags: 'odd' },
      {},
    ])).toBe(2);
  });

  it('labels a row sent unreconciled', () => {
    expect(decisionLabel('approved', ['amount_differs'])).toBe('sent unreconciled');
    expect(decisionLabel('approved', null)).toBe('approved');
    expect(decisionLabel('pending', null)).toBe('pending');
  });
});
