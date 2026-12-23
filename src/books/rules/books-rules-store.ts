// books-rules-store.ts — the stored books rules: one YAML document, one row. Owner-only data. A document that does not
// pass parseBooksRules is never saved, so what is stored always reads.

import type { DbPool } from '../../db/connection.js';
import { BooksRulesError, parseBooksRules, type BooksRules } from './books-rules.js';

export class BooksRulesStore {
  constructor(private readonly pool: Pick<DbPool, 'query'>) {}

  async get(): Promise<{ yaml: string; updatedAt: string | null }> {
    const { rows } = await this.pool.query<{ yaml: string; updated_at: Date }>('SELECT yaml, updated_at FROM books_rules WHERE id = 1');
    return rows[0] ? { yaml: rows[0].yaml, updatedAt: rows[0].updated_at.toISOString() } : { yaml: '', updatedAt: null };
  }

  /** Saves the owner's rules, or throws BooksRulesError saying what is wrong. Nothing is saved then. */
  async put(source: unknown): Promise<{ updatedAt: string }> {
    if (typeof source !== 'string') throw new BooksRulesError('yaml must be text');
    parseBooksRules(source);
    const { rows } = await this.pool.query<{ updated_at: Date }>(
      `INSERT INTO books_rules (id, yaml) VALUES (1, $1)
       ON CONFLICT (id) DO UPDATE SET yaml = EXCLUDED.yaml, updated_at = now() RETURNING updated_at`, [source]);
    return { updatedAt: rows[0]!.updated_at.toISOString() };
  }

  /** The stored rules, checked; null when none are saved. */
  async rules(): Promise<BooksRules | null> {
    const { yaml } = await this.get();
    return yaml.trim() === '' ? null : parseBooksRules(yaml);
  }
}
