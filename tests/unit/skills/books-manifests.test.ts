import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// The books tools are reached by delegation and by scheduled jobs. A tool declared `sensitivity: elevated` is refused in both
// (it needs a live principal turn: ADR-017, ADR-060), so the books agent got "blocked" for every call. Pin the settings that work.

const dir = join(import.meta.dirname, '..', '..', '..', 'skills', 'books', 'tools');
const tools = readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);

const READS = ['books-review-queue', 'books-summary', 'books-uploads'];
// The books rules (ADR-109): reading them is read-only; proposing writes only a proposal the owner's console applies.
const RULES: Record<string, string> = { 'books-rules-read': 'none', 'books-rules-propose': 'low' };
const manifest = (name: string) => JSON.parse(readFileSync(join(dir, name, 'tool.json'), 'utf-8')) as Record<string, unknown>;

describe('books tool manifests', () => {
  it('finds the five tools', () => {
    expect(tools.sort()).toEqual([...READS, ...Object.keys(RULES)].sort());
  });

  it.each(READS)('%s can run from a delegation or a scheduled job, and only for the books agent', (name) => {
    const m = manifest(name);
    expect(m['sensitivity']).toBe('normal');                 // 'elevated' would block delegated and scheduled calls
    expect(m['action_risk']).toBe('none');                   // read-only
    expect(m['allowed_callers']).toEqual(['books']);         // what keeps other agents out
    expect(m['capabilities']).toEqual(['booksReader']);      // the read-only facade
  });

  it.each(Object.entries(RULES))('%s uses only the rule assistant, which cannot apply a proposal, and only for the books agent', (name, risk) => {
    const m = manifest(name);
    expect(m['sensitivity']).toBe('normal');
    expect(m['action_risk']).toBe(risk);
    expect(m['allowed_callers']).toEqual(['books']);
    expect(m['capabilities']).toEqual(['booksRuleAssistant']);
  });
});
