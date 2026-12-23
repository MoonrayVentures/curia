// build-entry.ts — what posting a bank row to QuickBooks would create, or why a person must enter it (ADR-109). A port of
// `build_entry` and the per-row rules of `post_batch` in books/posting.py (mowmowaccounting), rule for rule: the poster's
// tests are ported as this module's tests. Pure: no QuickBooks, no database. It never creates anything; it says what would be.
//
// A row is exactly one of: an entry to create (a Purchase, a Deposit or a Transfer), enter by hand with the reason, or
// skipped (already in QuickBooks, or covered by the other leg of a transfer). Nothing is guessed: a row that cannot be turned
// into a plain entry is returned for a person.

import type { BankAccountRule, BooksRules } from '../rules/books-rules.js';
import { QboRefs, Unpostable } from './qbo-refs.js';

export interface Flag { kind: string; message?: string }

/** The row as the owner approved it: pushed data with their edits merged in, and `unreconciled` set only by their choice. */
export type PostingRow = Record<string, unknown>;

export type EntityKind = 'Purchase' | 'Deposit' | 'Transfer';

/** What an entry would be, in terms the owner can read. */
export interface EntrySummary {
  entity: EntityKind;
  date: string;
  /** Dollars, always positive. */
  amount: number;
  /** The bank or card account the money moves in or out of (a transfer: the account it leaves). */
  account: string;
  /** What it is booked to (a transfer: the account it goes to). */
  category: string;
  vendor: string | null;
  /** The vendor does not exist in QuickBooks yet and would be created when the row is posted. */
  newVendor: boolean;
  location: string | null;
  klass: string | null;
  taxCode: string | null;
  memo: string;
  sentUnreconciled: boolean;
}

export type Plan =
  | { kind: 'entry'; entity: EntityKind; payload: Record<string, unknown>; vendorToCreate: string | null; summary: EntrySummary }
  | { kind: 'manual'; reason: string }
  | { kind: 'skipped'; reason: string };

/** Flags that stop a row until it has a category, or the owner sends it unreconciled. */
export const BLOCKING_FLAGS = ['needs_category', 'row_error', 'unpaired_transfer', 'amount_differs', 'date_differs'] as const;
/** Why a row was sent unreconciled, in words for the person reading the entry in QuickBooks. */
const FLAG_REASONS: Record<string, string> = {
  needs_category: 'no category was suggested',
  unpaired_transfer: 'the other side of the transfer was not found',
  amount_differs: 'amount differs from QuickBooks',
  date_differs: 'date differs from QuickBooks',
};

/** QuickBooks' own account types, as the account lists on the Rules tab name them (the labels QuickBooks shows). */
const TYPE_LABELS: Record<string, string> = {
  'Bank': 'Bank',
  'Credit Card': 'Credit Card',
  'Accounts Receivable': 'Accounts receivable (A/R)',
  'Accounts Payable': 'Accounts payable (A/P)',
  'Other Current Asset': 'Current assets',
  'Fixed Asset': 'Property, plant and equipment',
  'Equity': 'Equity',
  'Other Current Liability': 'Other Current Liabilities',
};

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const ref = (value: string) => ({ value });

function flagsOf(row: PostingRow): Flag[] {
  return Array.isArray(row['flags']) ? (row['flags'] as unknown[]).filter((f): f is Flag => typeof f === 'object' && f !== null && typeof (f as Flag).kind === 'string') : [];
}

function openFlags(row: PostingRow): string[] {
  const kinds: string[] = [];
  for (const f of flagsOf(row)) if ((BLOCKING_FLAGS as readonly string[]).includes(f.kind) && !kinds.includes(f.kind)) kinds.push(f.kind);
  return kinds;
}

/** '' for an ordinary row. For a row the owner sent unreconciled: the note for the QuickBooks memo. */
function unreconciledNote(row: PostingRow): string {
  const open = openFlags(row);
  if (open.length === 0) return '';
  const sent = row['unreconciled'];
  if (!Array.isArray(sent) || !open.every(k => sent.includes(k))) throw new Unpostable(`unresolved flag: ${open.join(', ')}`);
  if (open.includes('row_error')) throw new Unpostable('the row has an error in its data: enter it by hand');
  return ` – sent unreconciled from Curia: ${open.map(k => FLAG_REASONS[k]).join('; ')}`;
}

/** Whether a category's QuickBooks account is one of the types the owner's rules say are entered by hand. */
function isBalanceSheet(refs: QboRefs, category: string, types: string[]): boolean {
  const info = refs.accountInfo(category);
  if (!info) return false;                 // unknown: account() says so, in words
  const wanted = new Set(types.map(t => t.toLowerCase()));
  return [TYPE_LABELS[info.AccountType ?? ''], info.AccountType, info.AccountSubType].some(t => !!t && wanted.has(t.toLowerCase()));
}

function buildEntry(row: PostingRow, refs: QboRefs, rules: BooksRules): Extract<Plan, { kind: 'entry' }> {
  const id = str(row['id']);
  const category = str(row['category']);
  if (!category) throw new Unpostable('no category');
  const note = unreconciledNote(row);
  const amount = Number(str(row['amount']));
  if (!Number.isFinite(amount)) throw new Unpostable('the amount does not read as a number: enter it by hand');
  if (amount === 0) throw new Unpostable('the amount is zero: nothing to post');
  // The date goes into the search of QuickBooks made before posting, and comes from a bank file: it must be a plain date.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str(row['date']))) throw new Unpostable('the date is not YYYY-MM-DD: enter it by hand');
  const accountId = str(row['account']);
  const bank: BankAccountRule | undefined = rules.accounts.find(a => a.id === accountId);
  if (!bank) throw new Unpostable(`The bank account "${accountId}" is not in the books rules: add it on the Rules tab`);
  const memo = rules.posting.memo.replace('{id}', id) + note;
  const base = { TxnDate: str(row['date']), PrivateNote: memo };
  const sentUnreconciled = note !== '';
  const location = str(row['location']);
  const klass = str(row['class']);
  const taxCode = str(row['tax_code']);

  if (row['transfer']) {
    if (amount > 0 && openFlags(row).includes('unpaired_transfer')) throw new Unpostable('this transfer has no other leg to post it from: enter it by hand');
    if (amount > 0) throw new Unpostable('covered by the other leg of the transfer');       // one entry per pair: the paying side posts it
    const payload = { ...base, FromAccountRef: ref(refs.account(bank.qbo_account)), ToAccountRef: ref(refs.account(category)), Amount: -amount };
    return {
      kind: 'entry', entity: 'Transfer', payload, vendorToCreate: null,
      summary: { entity: 'Transfer', date: base.TxnDate, amount: -amount, account: bank.qbo_account, category, vendor: null, newVendor: false, location: null, klass: null, taxCode: null, memo, sentUnreconciled },
    };
  }

  if (isBalanceSheet(refs, category, rules.posting.balance_sheet_account_types) || category.startsWith('(')) {
    throw new Unpostable(`${category} is a balance-sheet account (bill payment, reimbursement or journal entry): enter it by hand`);
  }
  if (location && rules.posting.require_class_for_locations.includes(location) && !klass) throw new Unpostable(`a ${location} line needs a class`);

  const line = { Amount: Math.abs(amount), Description: str(row['description']) };
  const detailRef: Record<string, unknown> = { AccountRef: ref(refs.account(category)) };
  if (taxCode) detailRef['TaxCodeRef'] = ref(refs.taxCode(taxCode));
  if (klass) detailRef['ClassRef'] = ref(refs.klass(klass));
  const entry: Record<string, unknown> = { ...base, GlobalTaxCalculation: 'TaxInclusive' };
  if (location) entry['DepartmentRef'] = ref(refs.department(location));
  const bankId = refs.account(bank.qbo_account);

  if (amount < 0) {
    const vendor = (str(row['payee']) || str(row['description'])).slice(0, 100);
    const vendorId = refs.vendor(vendor);
    Object.assign(entry, {
      AccountRef: ref(bankId), PaymentType: bank.kind === 'card' ? 'CreditCard' : 'Cash',
      EntityRef: { value: vendorId, type: 'Vendor' },
      Line: [{ ...line, DetailType: 'AccountBasedExpenseLineDetail', AccountBasedExpenseLineDetail: detailRef }],
    });
    return {
      kind: 'entry', entity: 'Purchase', payload: entry, vendorToCreate: vendorId === null ? vendor : null,
      summary: { entity: 'Purchase', date: base.TxnDate, amount: Math.abs(amount), account: bank.qbo_account, category, vendor, newVendor: vendorId === null, location: location || null, klass: klass || null, taxCode: taxCode || null, memo, sentUnreconciled },
    };
  }
  if (bank.kind === 'card') throw new Unpostable('a credit on the card (refund) needs a vendor credit: enter it by hand');
  Object.assign(entry, { DepositToAccountRef: ref(bankId), Line: [{ ...line, DetailType: 'DepositLineDetail', DepositLineDetail: detailRef }] });
  return {
    kind: 'entry', entity: 'Deposit', payload: entry, vendorToCreate: null,
    summary: { entity: 'Deposit', date: base.TxnDate, amount: Math.abs(amount), account: bank.qbo_account, category, vendor: null, newVendor: false, location: location || null, klass: klass || null, taxCode: taxCode || null, memo, sentUnreconciled },
  };
}

/**
 * What posting an approved row would do. The checks come in the poster's order: already in QuickBooks, never compared with
 * QuickBooks, then the entry itself. A row the owner has not approved is not planned at all (it is not offered).
 */
export function planRow(row: PostingRow, refs: QboRefs, rules: BooksRules): Plan {
  const status = row['qbo_status'];
  if (status === 'already booked' || status === 'TIMING') return { kind: 'skipped', reason: 'already in QuickBooks' };
  if (status === null || status === undefined) return { kind: 'manual', reason: 'not compared with QuickBooks yet, so it could already be booked' };
  try {
    return buildEntry(row, refs, rules);
  } catch (err) {
    if (!(err instanceof Unpostable)) throw err;
    return err.message.startsWith('covered by') ? { kind: 'skipped', reason: err.message } : { kind: 'manual', reason: err.message };
  }
}
