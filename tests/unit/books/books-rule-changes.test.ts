// The changes the assistant may propose to the books rules: shape checks, how each is made, and that the whole result
// must still pass the rules' own checks.
import { describe, it, expect } from 'vitest';
import { BooksRulesError, parseBooksRules } from '../../../src/books/rules/books-rules.js';
import { applyChanges, deepEqual, loadDocument, readWanted, valueAt, type RuleChange } from '../../../src/books/rules/books-rule-changes.js';

const BASE = `accounts:
  - { id: chequing-1, qbo_account: Chequing, kind: chequing }
posting:
  memo: "From bank download – Row {id}"
month_end:
  card_statement_ends: [2026-01-27, 2026-02-27]
  payroll_split:
    2026: { First Location: 0.9, Second Location: 0.1 }
`;
const change = (op: RuleChange['op'], path: string[], value: RuleChange['value'] = null): RuleChange => ({ op, path, value, was: null });
const refuses = (fn: () => unknown, message: RegExp) => { expect(fn).toThrow(BooksRulesError); expect(fn).toThrow(message); };

describe('readWanted', () => {
  it('accepts set, add and remove with a path that starts in a known section', () => {
    expect(readWanted({ op: 'set', path: ['posting', 'memo'], value: 'x {id}' })).toEqual({ op: 'set', path: ['posting', 'memo'], value: 'x {id}' });
    expect(readWanted({ op: 'remove', path: ['month_end', 'card_statement_ends'] })).toEqual({ op: 'remove', path: ['month_end', 'card_statement_ends'], value: undefined });
  });
  it('refuses a bad shape, saying what is wrong', () => {
    refuses(() => readWanted('nope'), /must be an object/);
    refuses(() => readWanted({ op: 'replace', path: ['posting'] }), /set, add or remove/);
    refuses(() => readWanted({ op: 'set', path: 'posting.memo', value: 1 }), /list of 1 to 6 key names/);
    refuses(() => readWanted({ op: 'set', path: [], value: 1 }), /list of 1 to 6 key names/);
    refuses(() => readWanted({ op: 'set', path: ['secrets', 'x'], value: 1 }), /starts with accounts, posting, month_end/);
    refuses(() => readWanted({ op: 'add', path: ['accounts'] }), /add needs a "value"/);
  });
});

describe('applyChanges', () => {
  it('sets a value and keeps the rest', () => {
    const out = applyChanges(BASE, [change('set', ['posting', 'memo'], 'New {id}')]);
    expect(parseBooksRules(out).posting.memo).toBe('New {id}');
    expect(parseBooksRules(out).accounts).toHaveLength(1);
  });
  it('adds to a list, creating it when there is none, and keeps a year key as a year', () => {
    const out = applyChanges(BASE, [
      change('add', ['month_end', 'card_statement_ends'], '2026-03-27'),
      change('add', ['posting', 'balance_sheet_account_types'], 'Bank'),
      change('set', ['month_end', 'payroll_split', '2027'], { 'First Location': 1 }),
    ]);
    const r = parseBooksRules(out);
    expect(r.month_end.card_statement_ends).toEqual(['2026-01-27', '2026-02-27', '2026-03-27']);
    expect(r.posting.balance_sheet_account_types).toEqual(['Bank']);
    expect(Object.keys(r.month_end.payroll_split!)).toEqual(['2026', '2027']);
  });
  it('adds an account as an object and removes one by its exact value', () => {
    const card = { id: 'card-9', qbo_account: 'Invented Card', kind: 'card' };
    const added = applyChanges(BASE, [change('add', ['accounts'], card)]);
    expect(parseBooksRules(added).accounts.map(a => a.id)).toEqual(['chequing-1', 'card-9']);
    const removed = applyChanges(added, [change('remove', ['accounts'], card)]);
    expect(parseBooksRules(removed).accounts.map(a => a.id)).toEqual(['chequing-1']);
  });
  it('removes a key when no value is given', () => {
    expect(loadDocument(applyChanges(BASE, [change('remove', ['posting', 'memo'])]))['posting']).toEqual({});
  });
  it('works on an empty document', () => {
    const out = applyChanges('', [change('add', ['accounts'], { id: 'a', qbo_account: 'A', kind: 'other' })]);
    expect(parseBooksRules(out).accounts).toHaveLength(1);
  });
  it('refuses what cannot be made: nothing to remove, a list entry that is not there, a non-list, a key through a list', () => {
    refuses(() => applyChanges(BASE, [change('remove', ['month_end', 'nothing'])]), /nothing at month_end › nothing to remove/);
    refuses(() => applyChanges(BASE, [change('remove', ['month_end', 'card_statement_ends'], '2030-01-01')]), /has no such entry/);
    refuses(() => applyChanges(BASE, [change('add', ['posting', 'memo'], 'x')]), /not a list/);
    refuses(() => applyChanges(BASE, [change('set', ['accounts', '0', 'kind'], 'card')]), /accounts is not a map/);
  });
  it('refuses a result that would not pass the rules\' checks, and says why', () => {
    refuses(() => applyChanges(BASE, [change('set', ['posting', 'memo'], 'no marker')]), /That would make the rules invalid: posting.memo needs \{id\}/);
    refuses(() => applyChanges(BASE, [change('add', ['accounts'], { id: 'x', qbo_account: 'X', kind: 'savings' })]), /invalid: Account 2/);
    refuses(() => applyChanges(BASE, [change('add', ['month_end', 'card_statement_ends'], '2025-01-01')]), /in date order/);
  });
  it('does not change the document it was given', () => {
    const doc = loadDocument(BASE);
    applyChanges(BASE, [change('add', ['month_end', 'card_statement_ends'], '2026-03-27')]);
    expect(valueAt(doc, ['month_end', 'card_statement_ends'])).toEqual(['2026-01-27', '2026-02-27']);
  });
});

describe('valueAt and deepEqual', () => {
  it('reads a path, and returns undefined for a missing one or a path through a list', () => {
    const doc = loadDocument(BASE);
    expect(valueAt(doc, ['posting', 'memo'])).toBe('From bank download – Row {id}');
    expect(valueAt(doc, ['posting', 'nothing'])).toBeUndefined();
    expect(valueAt(doc, ['accounts', '0'])).toBeUndefined();
  });
  it('compares by value, not by order of keys', () => {
    expect(deepEqual({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    expect(deepEqual(null, undefined)).toBe(false);
  });
});
