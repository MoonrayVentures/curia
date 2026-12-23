// The books rules document (stage 1 of docs/wip/2026-12-22-books-posting-in-curia.md): what it
// accepts, and that every refusal names what is wrong.
import { describe, it, expect } from 'vitest';
import { BooksRulesError, DEFAULT_MEMO, MAX_BOOKS_RULES_BYTES, parseBooksRules } from '../../../src/books/rules/books-rules.js';

const FULL = `
accounts:
  - { id: chequing-1234, qbo_account: Chequing, kind: chequing }
  - { id: card-5678, qbo_account: "Invented Card (5678)", kind: card }
posting:
  balance_sheet_account_types: [Bank, Credit Card]
  require_class_for_locations: [Second Location]
  memo: "From bank download – Row {id}"
month_end:
  locations: { first: First Location, second: Second Location }
  accounts: { chequing: Chequing, wages: "Payroll Expenses:Wages" }
  card_statement_ends: [2026-01-27, 2026-02-27]
  opening_card_share: { First Location: 0.6, Second Location: 0.4 }
  payroll_split:
    2026: { First Location: 0.9, Second Location: 0.1 }
  payroll_runs:
    - { date: 2026-05-31, wages: 2000.5, employer_taxes: 150, net: 1600, note: "invented run" }
  revenue_split_accounts: [Bank charges]
  phone_regex: '\\bBELL\\b|TELUS'
  phone_split: { First Location: 0.5, Second Location: 0.5 }
  bill_payment_booked_location: First Location
`;

const refuses = (source: string, message: RegExp) => {
  expect(() => parseBooksRules(source)).toThrow(BooksRulesError);
  expect(() => parseBooksRules(source)).toThrow(message);
};

describe('parseBooksRules', () => {
  it('reads a full document, keeping dates as text and unknown month_end settings as written', () => {
    const r = parseBooksRules(FULL);
    expect(r.accounts).toEqual([
      { id: 'chequing-1234', qbo_account: 'Chequing', kind: 'chequing' },
      { id: 'card-5678', qbo_account: 'Invented Card (5678)', kind: 'card' },
    ]);
    expect(r.posting).toEqual({ balance_sheet_account_types: ['Bank', 'Credit Card'], require_class_for_locations: ['Second Location'], memo: 'From bank download – Row {id}' });
    expect(r.month_end.card_statement_ends).toEqual(['2026-01-27', '2026-02-27']);
    expect(r.month_end.payroll_runs).toEqual([{ date: '2026-05-31', wages: 2000.5, employer_taxes: 150, net: 1600, note: 'invented run' }]);
    expect(r.month_end.payroll_split).toEqual({ '2026': { 'First Location': 0.9, 'Second Location': 0.1 } });
    expect(r.month_end.other).toEqual({
      phone_regex: '\\bBELL\\b|TELUS',
      phone_split: { 'First Location': 0.5, 'Second Location': 0.5 },
      bill_payment_booked_location: 'First Location',
    });
  });

  it('treats an empty or comment-only document as no rules, with a default memo', () => {
    for (const source of ['', '   \n', '# nothing yet\n']) {
      expect(parseBooksRules(source)).toEqual({ accounts: [], posting: { balance_sheet_account_types: [], require_class_for_locations: [], memo: DEFAULT_MEMO }, month_end: { other: {} } });
    }
  });

  it('refuses YAML that does not parse, saying only the parser\'s reason', () => {
    refuses('accounts: [unclosed', /The rules are not valid YAML/);
  });

  it('refuses a document that is not sections, and a section it does not know', () => {
    refuses('- just a list', /must be sections/);
    refuses('acounts: []', /Unknown section "acounts"/);
  });

  it('checks each account: its keys, its kind, and that ids are not repeated', () => {
    refuses('accounts: [{ id: a, qbo_account: A, kind: savings }]', /Account 1: "kind" is chequing, card, other/);
    refuses('accounts: [{ id: a, qbo_account: A, kind: card, colour: red }]', /unknown key "colour"/);
    refuses('accounts: [{ id: a, kind: card }]', /Account 1's qbo_account needs some text/);
    refuses('accounts: [{ id: a, qbo_account: A, kind: card }, { id: a, qbo_account: B, kind: card }]', /Account 2: the id appears twice/);
    refuses('accounts: nope', /accounts must be a list/);
  });

  it('checks posting: known keys only, and a memo that carries the row id', () => {
    refuses('posting: { memoo: x }', /unknown key "memoo"/);
    refuses('posting: { memo: "no marker here" }', /posting.memo needs \{id\}/);
    refuses('posting: { balance_sheet_account_types: Bank }', /must be a list/);
  });

  it('checks month_end dates, ordering, amounts and shares', () => {
    refuses('month_end: { card_statement_ends: [2026-02-30] }', /must be a date written YYYY-MM-DD/);
    refuses('month_end: { card_statement_ends: [2026-02-27, 2026-01-27] }', /in date order/);
    refuses('month_end: { payroll_runs: [{ date: 2026-05-31, wages: -1, employer_taxes: 1, net: 1 }] }', /wages must be a number of at least 0/);
    refuses('month_end: { payroll_runs: [{ date: 2026-05-31, wages: 1, employer_taxes: 1 }] }', /net must be a number/);
    refuses('month_end: { opening_card_share: { A: 0.5, B: 0.4 } }', /the shares add up to 0.9, not 1/);
    refuses('month_end: { payroll_split: { year: { A: 1 } } }', /"year" is not a year/);
    refuses('month_end: { fee_split: { A: 1.5 } }', /must be a share between 0 and 1/);
  });

  it('checks any *_regex setting compiles, and bounds its size', () => {
    refuses('month_end: { phone_regex: "(" }', /month_end.phone_regex is not a valid regular expression/);
    refuses(`month_end: { phone_regex: "${'a'.repeat(301)}" }`, /longer than 300 characters/);
  });

  it('refuses a document over the size limit', () => {
    refuses(`# ${'x'.repeat(MAX_BOOKS_RULES_BYTES)}`, /larger than 256 KB/);
  });

  it('does not quote what it was given in a refusal beyond a short key name', () => {
    const long = 'k'.repeat(500);
    try {
      parseBooksRules(`${long}: 1`);
      throw new Error('should have refused');
    } catch (err) {
      expect((err as Error).message.length).toBeLessThan(120);
    }
  });
});
