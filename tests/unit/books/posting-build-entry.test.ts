// What posting a bank row would create, or why a person must enter it. Ported case for case from the poster's tests
// (books/posting.py, tests/test_posting.py in mowmowaccounting), with invented names, so any difference from the poster shows.
import { describe, it, expect } from 'vitest';
import { parseBooksRules } from '../../../src/books/rules/books-rules.js';
import { planRow, type Plan, type PostingRow } from '../../../src/books/posting/build-entry.js';
import { QboRefs, type RefData } from '../../../src/books/posting/qbo-refs.js';

const RULES = parseBooksRules(`
accounts:
  - { id: chequing-1, qbo_account: Chequing, kind: chequing }
  - { id: card-1, qbo_account: "Invented Card (1)", kind: card }
posting:
  balance_sheet_account_types: [Bank, Credit Card, Accounts payable (A/P), Equity]
  require_class_for_locations: [Second Location]
  memo: "From bank download – Row {id}"
`);

const DATA: RefData = {
  accounts: [
    { Id: '1', Name: 'Chequing', FullyQualifiedName: 'Chequing', AccountType: 'Bank' },
    { Id: '2', Name: 'Invented Card (1)', FullyQualifiedName: 'Invented Card (1)', AccountType: 'Credit Card' },
    { Id: '3', Name: 'Software subscriptions', FullyQualifiedName: 'Software subscriptions', AccountType: 'Expense' },
    { Id: '4', Name: 'Sales', FullyQualifiedName: 'Sales', AccountType: 'Income' },
    { Id: '5', Name: 'Accounts Payable (A/P)', FullyQualifiedName: 'Accounts Payable (A/P)', AccountType: 'Accounts Payable' },
    { Id: '6', Name: 'Bank charges', FullyQualifiedName: 'Bank charges', AccountType: 'Expense' },
    { Id: '7', Name: 'Owner contributions', FullyQualifiedName: 'Equity:Owner contributions', AccountType: 'Equity', AccountSubType: 'OwnersEquity' },
    { Id: '8', Name: 'Twin', FullyQualifiedName: 'Twin', AccountType: 'Expense' },
    { Id: '9', Name: 'Twin', FullyQualifiedName: 'Parent:Twin', AccountType: 'Expense' },
  ],
  classes: [{ Id: '20', Name: 'Operations' }],
  departments: [{ Id: '30', Name: 'First Location', FullyQualifiedName: 'First Location' }, { Id: '31', Name: 'Second Location', FullyQualifiedName: 'Second Location' }],
  taxCodes: [{ Id: '40', Name: 'HST ON' }, { Id: '41', Name: 'Exempt' }, { Id: '42', Name: 'Out of Scope' }],
  vendors: [{ Id: '50', DisplayName: 'Canva' }],
};
const refs = new QboRefs(DATA);

function row(over: Partial<PostingRow> = {}): PostingRow {
  return {
    id: 'r1', account: 'card-1', date: '2026-09-07', amount: '-19.00', description: 'CANVA* I04998', category: 'Software subscriptions',
    tax_code: 'Out of Scope', location: 'First Location', flags: [], qbo_status: 'MISSING', ...over,
  };
}
const plan = (over: Partial<PostingRow> = {}): Plan => planRow(row(over), refs, RULES);
const entry = (p: Plan) => { if (p.kind !== 'entry') throw new Error(`expected an entry, got ${JSON.stringify(p)}`); return p; };
const manual = (p: Plan) => { if (p.kind !== 'manual') throw new Error(`expected enter-by-hand, got ${JSON.stringify(p)}`); return p.reason; };

describe('a card expense', () => {
  it('becomes a Purchase paid by credit card, with the memo, location, tax code and the new vendor to create', () => {
    const p = entry(plan());
    expect(p.entity).toBe('Purchase');
    expect(p.payload).toMatchObject({
      PaymentType: 'CreditCard', AccountRef: { value: '2' }, GlobalTaxCalculation: 'TaxInclusive', DepartmentRef: { value: '30' },
      PrivateNote: 'From bank download – Row r1', TxnDate: '2026-09-07', EntityRef: { value: null, type: 'Vendor' },
    });
    const line = (p.payload['Line'] as Array<Record<string, unknown>>)[0]!;
    expect(line).toMatchObject({ Amount: 19, Description: 'CANVA* I04998', DetailType: 'AccountBasedExpenseLineDetail' });
    expect(line['AccountBasedExpenseLineDetail']).toEqual({ AccountRef: { value: '3' }, TaxCodeRef: { value: '42' } });
    expect(p.vendorToCreate).toBe('CANVA* I04998');          // "CANVA* I04998" is not an existing vendor: created when posted, never in a preview
    expect(p.summary).toMatchObject({ entity: 'Purchase', amount: 19, account: 'Invented Card (1)', category: 'Software subscriptions', newVendor: true, location: 'First Location', sentUnreconciled: false });
  });
  it('reuses an existing vendor, found ignoring capitals, and creates none', () => {
    const p = entry(plan({ description: 'canva' }));
    expect(p.payload['EntityRef']).toEqual({ value: '50', type: 'Vendor' });
    expect(p.vendorToCreate).toBeNull();
    expect(p.summary.newVendor).toBe(false);
  });
  it('names the vendor from the payee when there is one', () => {
    expect(entry(plan({ payee: 'Canva' })).payload['EntityRef']).toEqual({ value: '50', type: 'Vendor' });
  });
  it('puts the class on the line when there is one', () => {
    const line = (entry(plan({ location: 'Second Location', class: 'Operations' })).payload['Line'] as Array<Record<string, Record<string, unknown>>>)[0]!;
    expect(line['AccountBasedExpenseLineDetail']!['ClassRef']).toEqual({ value: '20' });
  });
});

describe('chequing rows', () => {
  it('a deposit becomes a Deposit to the chequing account', () => {
    const p = entry(plan({ id: 'r2', account: 'chequing-1', amount: '9.32', description: 'Misc Payment STRIPE', category: 'Sales', tax_code: 'HST ON' }));
    expect(p.entity).toBe('Deposit');
    expect(p.payload['DepositToAccountRef']).toEqual({ value: '1' });
    expect((p.payload['Line'] as Array<Record<string, Record<string, unknown>>>)[0]!['DepositLineDetail']!['AccountRef']).toEqual({ value: '4' });
  });
  it('an expense is a cash Purchase', () => {
    expect(entry(plan({ id: 'r3', account: 'chequing-1', amount: '-6.00', category: 'Bank charges', tax_code: 'Exempt' })).payload['PaymentType']).toBe('Cash');
  });
  it('a credit on the card (a refund) needs a vendor credit, by hand', () => {
    expect(manual(plan({ amount: '12.00' }))).toMatch(/needs a vendor credit/);
  });
});

describe('transfers', () => {
  it('a paired transfer is one Transfer, from the paying side; the receiving side is covered', () => {
    const out = entry(plan({ id: 't1', account: 'chequing-1', amount: '-1000.00', category: 'Invented Card (1)', transfer: true, tax_code: 'Out of Scope', location: '' }));
    expect(out.entity).toBe('Transfer');
    expect(out.payload).toMatchObject({ FromAccountRef: { value: '1' }, ToAccountRef: { value: '2' }, Amount: 1000 });
    expect(plan({ id: 't2', account: 'card-1', amount: '1000.00', category: 'Chequing', transfer: true })).toEqual({ kind: 'skipped', reason: 'covered by the other leg of the transfer' });
  });
  it('an unpaired transfer is posted from its paying side only, and the other side says why', () => {
    const flags = [{ kind: 'unpaired_transfer' }];
    const common = { account: 'chequing-1', category: 'Invented Card (1)', transfer: true, flags, unreconciled: ['unpaired_transfer'] };
    expect(entry(plan({ id: 't1', amount: '-100.00', ...common })).entity).toBe('Transfer');
    expect(manual(plan({ id: 't2', amount: '100.00', ...common }))).toMatch(/no other leg/);
  });
});

describe('what is left for a person', () => {
  it('a balance-sheet category, whatever QuickBooks calls its type, or one written in brackets', () => {
    expect(manual(plan({ category: 'Accounts Payable (A/P)' }))).toMatch(/balance-sheet account/);   // 'Accounts Payable' is shown as "Accounts payable (A/P)"
    expect(manual(plan({ category: 'Owner contributions' }))).toMatch(/balance-sheet account/);      // by type; the account is "Equity:Owner contributions"
    expect(manual(plan({ category: '(Uncategorized)' }))).toMatch(/balance-sheet account/);
  });
  it('a row never compared with QuickBooks, which could already be booked', () => {
    expect(manual(plan({ qbo_status: null }))).toMatch(/not compared with QuickBooks/);
    expect(manual(plan({ qbo_status: undefined }))).toMatch(/not compared with QuickBooks/);
  });
  it('a line for a location that needs a class and has none', () => {
    expect(manual(plan({ location: 'Second Location' }))).toMatch(/Second Location line needs a class/);
  });
  it('a row with an unresolved flag or no category', () => {
    expect(manual(plan({ flags: [{ kind: 'needs_category', message: 'x' }] }))).toMatch(/unresolved flag: needs_category/);
    expect(manual(plan({ category: '' }))).toBe('no category');
  });
  it('an account missing from QuickBooks, ambiguous in it, or missing from the rules, each explained', () => {
    expect(manual(plan({ category: 'Imaginary account' }))).toBe('Account "Imaginary account" not found in QuickBooks');
    expect(manual(plan({ category: 'Twin' }))).toBe('Account "Twin" is ambiguous in QuickBooks');
    expect(manual(plan({ account: 'card-9' }))).toMatch(/"card-9" is not in the books rules: add it on the Rules tab/);
    expect(manual(plan({ location: 'Nowhere' }))).toBe('Location "Nowhere" not found in QuickBooks');
    expect(manual(plan({ tax_code: 'Made Up' }))).toBe('TaxCode "Made Up" not found in QuickBooks');
  });
  it('a date that is not a plain date (it is put into a QuickBooks search)', () => {
    expect(manual(plan({ date: "2026-11-02' or Id != '" }))).toMatch(/not YYYY-MM-DD/);
    expect(manual(plan({ date: '11/02/2026' }))).toMatch(/not YYYY-MM-DD/);
  });
  it('an amount that is not a number, or is zero', () => {
    expect(manual(plan({ amount: 'abc' }))).toMatch(/does not read as a number/);
    expect(manual(plan({ amount: '0.00' }))).toMatch(/zero/);
  });
});

describe('already in QuickBooks', () => {
  it('is skipped, even when sent unreconciled', () => {
    expect(plan({ qbo_status: 'already booked' })).toEqual({ kind: 'skipped', reason: 'already in QuickBooks' });
    expect(plan({ qbo_status: 'TIMING', flags: [{ kind: 'amount_differs' }], unreconciled: ['amount_differs'] })).toEqual({ kind: 'skipped', reason: 'already in QuickBooks' });
  });
});

describe('a flagged row sent unreconciled (ADR-101)', () => {
  it('is posted with a note in the memo that says why', () => {
    const flags = [{ kind: 'amount_differs', message: 'x' }, { kind: 'large_amount', message: 'y' }];
    const p = entry(plan({ id: 'u1', flags, unreconciled: ['amount_differs'] }));
    expect(p.payload['PrivateNote']).toBe('From bank download – Row u1 – sent unreconciled from Curia: amount differs from QuickBooks');
    expect(p.summary.sentUnreconciled).toBe(true);
  });
  it('names every open flag', () => {
    const p = entry(plan({ id: 'u1', flags: [{ kind: 'date_differs' }, { kind: 'needs_category' }], unreconciled: ['date_differs', 'needs_category'] }));
    expect(String(p.payload['PrivateNote'])).toMatch(/date differs from QuickBooks; no category was suggested$/);
  });
  it('an ordinary row has the ordinary memo', () => {
    expect(entry(plan({ id: 'o1', unreconciled: null })).payload['PrivateNote']).toBe('From bank download – Row o1');
  });
  it('a flag that was not sent still stops the row', () => {
    const flags = [{ kind: 'amount_differs' }, { kind: 'date_differs' }];
    expect(manual(plan({ flags, unreconciled: ['amount_differs'] }))).toMatch(/date_differs/);
    expect(manual(plan({ flags: flags.slice(0, 1), unreconciled: [] }))).toMatch(/unresolved flag/);
    expect(manual(plan({ flags: flags.slice(0, 1), unreconciled: 'amount_differs' }))).toMatch(/unresolved flag/);
  });
  it('still needs a category and every other rule', () => {
    const flags = [{ kind: 'needs_category' }];
    expect(manual(plan({ category: '', flags, unreconciled: ['needs_category'] }))).toBe('no category');
    expect(manual(plan({ category: 'Accounts Payable (A/P)', flags, unreconciled: ['needs_category'] }))).toMatch(/balance-sheet/);
    expect(manual(plan({ location: 'Second Location', flags, unreconciled: ['needs_category'] }))).toMatch(/needs a class/);
  });
  it('a row with a data error is never posted, even when sent unreconciled', () => {
    expect(manual(plan({ flags: [{ kind: 'row_error' }], unreconciled: ['row_error'] }))).toMatch(/error in its data/);
  });
});
