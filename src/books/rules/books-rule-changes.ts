// books-rule-changes.ts — the changes the assistant may propose to the books rules, and how they are made.
//
// The books rules are a nested document, so a change names a path into it: `set` a value, `add` an entry to a list, or
// `remove` an entry from a list (or the key itself). A path is a list of key names, never an index, so a change means the
// same thing however the list has since grown. Each change records the value at its path when it was proposed (`was`);
// if any has changed by the time the owner applies, nothing is applied. After the changes are made the whole document must
// pass parseBooksRules, so a proposal that would break the rules is refused when it is made. Pure functions: no database.
//
// Applying rewrites the YAML text from the changed document, so comments in it are not kept (the same as the Household
// Budget's rules).

import * as yaml from 'js-yaml';
import { BooksRulesError, parseBooksRules } from './books-rules.js';

export const MAX_RULE_CHANGES = 50;
const MAX_PATH = 6;
const MAX_KEY = 100;
const SECTIONS = ['accounts', 'posting', 'month_end'];

export type Json = null | string | number | boolean | Json[] | { [key: string]: Json };
export type Op = 'set' | 'add' | 'remove';

/** A change as proposed: what to do, where, and what was there. */
export interface RuleChange {
  op: Op;
  path: string[];
  /** The value to set or add, or the entry to remove; null when a remove deletes the key itself. */
  value: Json | null;
  /** The value at `path` when this was proposed; null when there was none. */
  was: Json | null;
}

const isObj = (v: unknown): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every(k => k in b && deepEqual(a[k], b[k]));
  }
  return false;
}

export const describePath = (path: string[]): string => path.join(' › ');

/** The document as a plain object; empty when the text has nothing in it. Throws BooksRulesError if it is not YAML. */
export function loadDocument(source: string): Record<string, Json> {
  if (source.split('\n').every(line => /^\s*(#.*)?$/.test(line))) return {};
  let loaded: unknown;
  try {
    loaded = yaml.load(source, { schema: yaml.JSON_SCHEMA });
  } catch (err) {
    throw new BooksRulesError(`The rules are not valid YAML: ${(err as { reason?: string }).reason ?? 'syntax error'}`);
  }
  if (loaded === undefined || loaded === null) return {};
  if (!isObj(loaded)) throw new BooksRulesError('The rules must be sections: accounts, posting, month_end');
  return loaded;
}

export const dumpDocument = (doc: Record<string, Json>): string => yaml.dump(doc, { schema: yaml.JSON_SCHEMA, lineWidth: -1, noRefs: true });

/** The value at a path, or undefined when there is none. */
export function valueAt(doc: Record<string, Json>, path: string[]): Json | undefined {
  let here: Json | undefined = doc;
  for (const key of path) {
    if (!isObj(here) || !Object.prototype.hasOwnProperty.call(here, key)) return undefined;
    here = here[key];
  }
  return here;
}

/** One asked-for change, checked for its shape only. */
export function readWanted(raw: unknown): { op: Op; path: string[]; value: Json | undefined } {
  if (!isObj(raw)) throw new BooksRulesError('Each change must be an object with "op", "path" and, for set and add, "value"');
  const op = raw['op'];
  if (op !== 'set' && op !== 'add' && op !== 'remove') throw new BooksRulesError('"op" is set, add or remove');
  const path = raw['path'];
  if (!Array.isArray(path) || path.length === 0 || path.length > MAX_PATH || !path.every(k => typeof k === 'string' && k.trim() !== '' && k.length <= MAX_KEY)) {
    throw new BooksRulesError(`"path" is a list of 1 to ${MAX_PATH} key names, such as ["month_end", "card_statement_ends"]`);
  }
  if (!SECTIONS.includes(path[0] as string)) throw new BooksRulesError(`A path starts with ${SECTIONS.join(', ')}, not "${(path[0] as string).slice(0, 40)}"`);
  const value = raw['value'] as Json | undefined;
  if ((op === 'set' || op === 'add') && value === undefined) throw new BooksRulesError(`${op} needs a "value"`);
  return { op, path: path as string[], value };
}

function clone<T extends Json>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** Makes one change in `doc`, which is changed in place. Throws BooksRulesError when it cannot be made. */
function make(doc: Record<string, Json>, c: RuleChange): void {
  const where = describePath(c.path);
  let parent: Record<string, Json> = doc;
  for (const [i, key] of c.path.slice(0, -1).entries()) {
    const next = Object.prototype.hasOwnProperty.call(parent, key) ? parent[key] : undefined;
    if (next === undefined) {
      if (c.op === 'remove') throw new BooksRulesError(`There is nothing at ${where} to remove`);
      parent[key] = {};
    } else if (!isObj(next)) {
      // A list or a value in the way: paths name keys, never positions in a list.
      throw new BooksRulesError(`${describePath(c.path.slice(0, i + 1))} is not a map, so ${where} cannot be reached. To change a list, add or remove its entries`);
    }
    parent = parent[key] as Record<string, Json>;
  }
  const last = c.path[c.path.length - 1]!;
  const at = Object.prototype.hasOwnProperty.call(parent, last) ? parent[last] : undefined;
  if (c.op === 'set') {
    parent[last] = clone(c.value as Json);
    return;
  }
  if (c.op === 'add') {
    if (at === undefined) parent[last] = [clone(c.value as Json)];
    else if (!Array.isArray(at)) throw new BooksRulesError(`${where} is not a list, so nothing can be added to it`);
    else at.push(clone(c.value as Json));
    return;
  }
  if (at === undefined) throw new BooksRulesError(`There is nothing at ${where} to remove`);
  if (c.value === null) {
    delete parent[last];
    return;
  }
  if (!Array.isArray(at)) throw new BooksRulesError(`${where} is not a list: remove the key itself (no value) instead`);
  const i = at.findIndex(x => deepEqual(x, c.value));
  if (i < 0) throw new BooksRulesError(`${where} has no such entry to remove`);
  at.splice(i, 1);
}

/** The document after the changes, as YAML text that has passed parseBooksRules. Throws BooksRulesError when it cannot. */
export function applyChanges(source: string, changes: RuleChange[]): string {
  const doc = loadDocument(source);
  for (const c of changes) make(doc, c);
  const text = dumpDocument(doc);
  try {
    parseBooksRules(text);
  } catch (err) {
    if (err instanceof BooksRulesError) throw new BooksRulesError(`That would make the rules invalid: ${err.message}`);
    throw err;
  }
  return text;
}
