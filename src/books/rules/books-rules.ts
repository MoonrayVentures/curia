// books-rules.ts — the books rules: one YAML document the owner reads and edits on the Books Rules tab, the same way as
// the Household Budget's rules (src/budget/rules.ts). It holds what posting to QuickBooks and the month-end run need that
// is the owner's to decide: which bank and card accounts the files come from and what QuickBooks calls them, how a row is
// posted, and the month-end settings.
//
//   accounts:
//     - { id: chequing-1234, qbo_account: Chequing, kind: chequing }
//   posting:
//     balance_sheet_account_types: [Bank, Credit Card]
//     require_class_for_locations: [Second Location]
//     memo: "From bank download – Row {id}"
//   month_end:
//     locations: { first: First Location, second: Second Location }
//     card_statement_ends: [2026-01-27, 2026-02-27]
//
// Pure functions: no database, and nothing from a bank file passes through here. An error names what is wrong and where,
// in words that are safe to show the owner. A rules document that does not pass is never saved.
//
// `month_end` keys this module knows are checked here; any other key is kept as written (a scalar, a list or a map of
// them) so a setting can be added before the month-end run reads it, and the run checks it when it does (stage 5).
// A key ending `_regex` must be a regular expression that compiles; a key ending `_split` must share money between
// locations, the shares adding up to 1.

import * as yaml from 'js-yaml';

export const MAX_BOOKS_RULES_BYTES = 256 * 1024;

const MAX_ACCOUNTS = 100;
const MAX_LIST = 500;
const MAX_TEXT = 200;
const MAX_REGEX = 300;
const MAX_DEPTH = 5;
const SHARE_TOLERANCE = 0.0001;

export const ACCOUNT_KINDS = ['chequing', 'card', 'other'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export interface BankAccountRule {
  /** The account as the bank file identifies it. */
  id: string;
  /** The account's name in QuickBooks, as QuickBooks shows it (the full "Parent:Child" name, or the leaf). */
  qbo_account: string;
  kind: AccountKind;
}

export interface PostingRules {
  /** A category of one of these QuickBooks account types is entered by hand, never posted. */
  balance_sheet_account_types: string[];
  /** A line for one of these locations with no class is entered by hand. */
  require_class_for_locations: string[];
  /** The memo on every entry made from a bank row. `{id}` is the row's id; QuickBooks is searched for it before a write. */
  memo: string;
}

export type Scalar = string | number | boolean;
export type Setting = Scalar | Setting[] | { [key: string]: Setting };

export interface PayrollRun { date: string; wages: number; employer_taxes: number; net: number; note?: string }

export interface MonthEndRules {
  locations?: Record<string, string>;
  accounts?: Record<string, string>;
  card_statement_ends?: string[];
  opening_card_share?: Record<string, number>;
  payroll_split?: Record<string, Record<string, number>>;
  payroll_runs?: PayrollRun[];
  revenue_split_accounts?: string[];
  /** Everything else in the section, kept as written. */
  other: Record<string, Setting>;
}

export interface BooksRules {
  accounts: BankAccountRule[];
  posting: PostingRules;
  month_end: MonthEndRules;
}

/** The document does not read as books rules. The message is safe to show the owner. */
export class BooksRulesError extends Error {}

export const DEFAULT_MEMO = 'From bank download – Row {id}';
const SECTIONS = ['accounts', 'posting', 'month_end'] as const;
const POSTING_KEYS = ['balance_sheet_account_types', 'require_class_for_locations', 'memo'] as const;
const MONTH_END_KNOWN = ['locations', 'accounts', 'card_statement_ends', 'opening_card_share', 'payroll_split', 'payroll_runs', 'revenue_split_accounts'] as const;

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (message: string): never => { throw new BooksRulesError(message); };

function text(v: unknown, where: string): string {
  if (typeof v !== 'string' || v.trim() === '') return fail(`${where} needs some text`);
  const t = v.trim();
  if (t.length > MAX_TEXT) return fail(`${where} is longer than ${MAX_TEXT} characters`);
  return t;
}

function list(v: unknown, where: string): unknown[] {
  if (!Array.isArray(v)) return fail(`${where} must be a list`);
  if (v.length > MAX_LIST) return fail(`${where} can have at most ${MAX_LIST} entries`);
  return v;
}

function strings(v: unknown, where: string): string[] {
  return list(v, where).map((x, i) => text(x, `${where}[${i + 1}]`));
}

function isDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

function date(v: unknown, where: string): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!isDate(s)) return fail(`${where} must be a date written YYYY-MM-DD`);
  return s;
}

function amount(v: unknown, where: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e9) return fail(`${where} must be a number of at least 0`);
  return v;
}

function share(v: unknown, where: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) return fail(`${where} must be a share between 0 and 1`);
  return v;
}

function shares(v: unknown, where: string): Record<string, number> {
  if (!isMap(v)) return fail(`${where} must list a share for each location`);
  const out: Record<string, number> = {};
  for (const [k, x] of Object.entries(v)) out[text(k, `A location in ${where}`)] = share(x, `${where}: ${k}`);
  if (Object.keys(out).length === 0) return fail(`${where} needs at least one location`);
  const sum = Object.values(out).reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 1) > SHARE_TOLERANCE) return fail(`${where}: the shares add up to ${Number(sum.toFixed(4))}, not 1`);
  return out;
}

function regex(v: unknown, where: string): string {
  if (typeof v !== 'string' || v.trim() === '') return fail(`${where} needs some text`);
  const s = v.trim();
  if (s.length > MAX_REGEX) return fail(`${where} is longer than ${MAX_REGEX} characters`);
  try {
    new RegExp(s, 'i');
  } catch {
    return fail(`${where} is not a valid regular expression`);
  }
  return s;
}

function textMap(v: unknown, where: string): Record<string, string> {
  if (!isMap(v)) return fail(`${where} must be a list of names`);
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) out[text(k, `A name in ${where}`)] = text(x, `${where}: ${k}`);
  return out;
}

function setting(v: unknown, where: string, depth = 0): Setting {
  if (depth > MAX_DEPTH) return fail(`${where} goes deeper than ${MAX_DEPTH} levels`);
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : fail(`${where} must be a finite number`);
  if (Array.isArray(v)) return list(v, where).map((x, i) => setting(x, `${where}[${i + 1}]`, depth + 1));
  if (isMap(v)) {
    const out: Record<string, Setting> = {};
    for (const [k, x] of Object.entries(v)) out[k] = setting(x, `${where}.${k}`, depth + 1);
    return out;
  }
  return fail(`${where} must be text, a number, yes/no, a list or a map`);
}

function readAccounts(v: unknown): BankAccountRule[] {
  if (v === undefined || v === null) return [];
  const rows = list(v, 'accounts');
  if (rows.length > MAX_ACCOUNTS) return fail(`accounts can have at most ${MAX_ACCOUNTS} entries`);
  const seen = new Set<string>();
  return rows.map((raw, i) => {
    const where = `Account ${i + 1}`;
    if (!isMap(raw)) return fail(`${where} needs "id", "qbo_account" and "kind"`);
    for (const k of Object.keys(raw)) if (!['id', 'qbo_account', 'kind'].includes(k)) fail(`${where}: unknown key "${k.slice(0, 40)}"; use id, qbo_account and kind`);
    const id = text(raw['id'], `${where}'s id`);
    if (seen.has(id)) fail(`${where}: the id appears twice`);
    seen.add(id);
    const kind = raw['kind'];
    if (typeof kind !== 'string' || !(ACCOUNT_KINDS as readonly string[]).includes(kind)) fail(`${where}: "kind" is ${ACCOUNT_KINDS.join(', ')}`);
    return { id, qbo_account: text(raw['qbo_account'], `${where}'s qbo_account`), kind: kind as AccountKind };
  });
}

function readPosting(v: unknown): PostingRules {
  const base: PostingRules = { balance_sheet_account_types: [], require_class_for_locations: [], memo: DEFAULT_MEMO };
  if (v === undefined || v === null) return base;
  if (!isMap(v)) return fail('"posting" must be a map');
  for (const k of Object.keys(v)) if (!(POSTING_KEYS as readonly string[]).includes(k)) fail(`posting: unknown key "${k.slice(0, 40)}"; use ${POSTING_KEYS.join(', ')}`);
  const memo = v['memo'] === undefined ? base.memo : text(v['memo'], 'posting.memo');
  if (!memo.includes('{id}')) fail('posting.memo needs {id}, which stands for the row: QuickBooks is searched for it before every write');
  return {
    balance_sheet_account_types: v['balance_sheet_account_types'] === undefined ? [] : strings(v['balance_sheet_account_types'], 'posting.balance_sheet_account_types'),
    require_class_for_locations: v['require_class_for_locations'] === undefined ? [] : strings(v['require_class_for_locations'], 'posting.require_class_for_locations'),
    memo,
  };
}

function readPayrollRuns(v: unknown): PayrollRun[] {
  return list(v, 'month_end.payroll_runs').map((raw, i) => {
    const where = `month_end.payroll_runs[${i + 1}]`;
    if (!isMap(raw)) return fail(`${where} needs date, wages, employer_taxes and net`);
    for (const k of Object.keys(raw)) if (!['date', 'wages', 'employer_taxes', 'net', 'note'].includes(k)) fail(`${where}: unknown key "${k.slice(0, 40)}"`);
    return {
      date: date(raw['date'], `${where}.date`), wages: amount(raw['wages'], `${where}.wages`),
      employer_taxes: amount(raw['employer_taxes'], `${where}.employer_taxes`), net: amount(raw['net'], `${where}.net`),
      ...(raw['note'] === undefined ? {} : { note: text(raw['note'], `${where}.note`) }),
    };
  });
}

function readMonthEnd(v: unknown): MonthEndRules {
  const out: MonthEndRules = { other: {} };
  if (v === undefined || v === null) return out;
  if (!isMap(v)) return fail('"month_end" must be a map');
  const known = new Set<string>(MONTH_END_KNOWN);
  for (const [key, value] of Object.entries(v)) {
    const where = `month_end.${key}`;
    switch (key) {
      case 'locations': out.locations = textMap(value, where); break;
      case 'accounts': out.accounts = textMap(value, where); break;
      case 'card_statement_ends': {
        const dates = list(value, where).map((d, i) => date(d, `${where}[${i + 1}]`));
        if (dates.some((d, i) => i > 0 && d <= dates[i - 1]!)) fail(`${where} must be in date order, each date once`);
        out.card_statement_ends = dates;
        break;
      }
      case 'opening_card_share': out.opening_card_share = shares(value, where); break;
      case 'payroll_split': {
        if (!isMap(value)) return fail(`${where} must give each year's shares`);
        const years: Record<string, Record<string, number>> = {};
        for (const [year, s] of Object.entries(value)) {
          if (!/^\d{4}$/.test(year)) fail(`${where}: "${year.slice(0, 20)}" is not a year`);
          years[year] = shares(s, `${where}.${year}`);
        }
        out.payroll_split = years;
        break;
      }
      case 'payroll_runs': out.payroll_runs = readPayrollRuns(value); break;
      case 'revenue_split_accounts': out.revenue_split_accounts = strings(value, where); break;
      default:
        if (known.has(key)) break;
        if (key.endsWith('_regex')) out.other[key] = regex(value, where);
        else if (key.endsWith('_split')) out.other[key] = shares(value, where);
        else out.other[key] = setting(value, where);
    }
  }
  return out;
}

function readDocument(source: string): Record<string, unknown> {
  // The parser refuses a document with nothing in it; here that is simply no rules.
  if (source.split('\n').every(line => /^\s*(#.*)?$/.test(line))) return {};
  let loaded: unknown;
  try {
    // The strict schema keeps 2026-05-31 as text and `no` as text, so what is typed is what is read.
    loaded = yaml.load(source, { schema: yaml.JSON_SCHEMA });
  } catch (err) {
    // Only the parser's own short reason is shown; nothing from the file is quoted.
    throw new BooksRulesError(`The rules are not valid YAML: ${(err as { reason?: string }).reason ?? 'syntax error'}`);
  }
  if (loaded === undefined || loaded === null) return {};
  if (!isMap(loaded)) return fail(`The rules must be sections: ${SECTIONS.join(', ')}`);
  for (const k of Object.keys(loaded)) if (!(SECTIONS as readonly string[]).includes(k)) fail(`Unknown section "${k.slice(0, 40)}": the rules have ${SECTIONS.join(', ')}`);
  return loaded;
}

/** The rules in the document, checked. Throws BooksRulesError naming the first thing wrong. */
export function parseBooksRules(source: string): BooksRules {
  if (Buffer.byteLength(source) > MAX_BOOKS_RULES_BYTES) fail(`The rules are larger than ${MAX_BOOKS_RULES_BYTES / 1024} KB`);
  const doc = readDocument(source);
  return { accounts: readAccounts(doc['accounts']), posting: readPosting(doc['posting']), month_end: readMonthEnd(doc['month_end']) };
}
