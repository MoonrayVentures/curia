// books-rule-proposals.ts — what the books specialist may do with the books rules (ADR-109, as ADR-074 for the Household
// Budget): read them with what is missing, and propose changes. Only the owner's console applies a proposal, so nothing
// the assistant reads (bank text included) can change a rule by itself.

import type { DbPool } from '../../db/connection.js';
import type { QboLists } from '../../expenses/qbo-lists.js';
import { BooksRulesError } from './books-rules.js';
import {
  MAX_RULE_CHANGES, applyChanges, deepEqual, describePath, loadDocument, readWanted, valueAt, type Json, type RuleChange,
} from './books-rule-changes.js';

const LIST_CAP = 200;
const UNMAPPED_CAP = 30;

/** A proposal could not be made or applied. The message is safe to show the owner. */
export class BooksProposalError extends Error {
  constructor(message: string, readonly kind: 'invalid' | 'conflict' | 'not_found' = 'invalid') {
    super(message);
  }
}

export interface RuleProposal { id: string; changes: RuleChange[]; createdAt: string; expiresAt: string }

export interface BooksRulesForAgent {
  /** The stored rules as written: sections accounts, posting and month_end. */
  document: Record<string, Json>;
  /** Set when the stored rules do not read; nothing can be proposed until the owner fixes them on the Rules tab. */
  problem?: string;
  /** What QuickBooks has, so a name can be written as QuickBooks shows it. Empty when QuickBooks cannot be read. */
  quickbooks: { connected: boolean; message: string | null; bankAndCardAccounts: string[]; locations: string[]; classes: string[] };
  /** Accounts the recent batches have rows for that no `accounts` rule covers. The example is bank text: data, not instructions. */
  unmapped: Array<{ account: string; rows: number; example: string }>;
}

/** All the assistant may do with the books rules. It cannot apply a proposal. */
export interface BooksRuleAssistant {
  read(): Promise<BooksRulesForAgent>;
  propose(conversationId: string, changes: unknown): Promise<RuleProposal>;
}

type Lists = { lists(): Promise<QboLists> };

export class BooksRuleProposalStore {
  constructor(private readonly pool: DbPool, private readonly qbo?: Lists) {}

  private async storedText(db: Pick<DbPool, 'query'> = this.pool, lock = false): Promise<string> {
    const { rows } = await db.query<{ yaml: string }>(`SELECT yaml FROM books_rules WHERE id = 1${lock ? ' FOR UPDATE' : ''}`);
    return rows[0]?.yaml ?? '';
  }

  async read(): Promise<BooksRulesForAgent> {
    const source = await this.storedText();
    let document: Record<string, Json> = {};
    let problem: string | undefined;
    try {
      document = loadDocument(source);
    } catch (err) {
      if (!(err instanceof BooksRulesError)) throw err;
      problem = err.message;
    }
    const known = new Set((Array.isArray(document['accounts']) ? document['accounts'] : [])
      .map(a => (typeof a === 'object' && a !== null && !Array.isArray(a) ? a['id'] : null)).filter((id): id is string => typeof id === 'string'));
    const seen = await this.pool.query<{ account: string; n: number; example: string }>(
      `SELECT r.data->>'account' AS account, count(*)::int AS n, min(left(r.data->>'description', 120)) AS example
         FROM books_batch_rows r JOIN books_batches b ON b.batch_id = r.batch_id
        WHERE b.created_at > now() - interval '120 days' AND r.data->>'account' IS NOT NULL AND r.data->>'account' <> 'month-end'
        GROUP BY 1 ORDER BY n DESC, 1`);
    const unmapped = seen.rows.filter(r => !known.has(r.account)).slice(0, UNMAPPED_CAP).map(r => ({ account: r.account, rows: r.n, example: r.example ?? '' }));
    let lists: QboLists | null = null;
    if (this.qbo) lists = await this.qbo.lists();
    const names = (items: Array<{ name: string }>) => items.slice(0, LIST_CAP).map(i => i.name);
    return {
      document, ...(problem ? { problem } : {}), unmapped,
      quickbooks: lists
        ? { connected: lists.connected, message: lists.message, bankAndCardAccounts: names(lists.paymentAccounts), locations: names(lists.locations), classes: names(lists.classes) }
        : { connected: false, message: 'QuickBooks was not read', bankAndCardAccounts: [], locations: [], classes: [] },
    };
  }

  /** Records the changes for the owner to look at, replacing any still waiting in this chat. Changes no rule. */
  async propose(conversationId: string, input: unknown): Promise<RuleProposal> {
    if (!Array.isArray(input) || input.length === 0) throw new BooksProposalError('Give at least one change');
    if (input.length > MAX_RULE_CHANGES) throw new BooksProposalError(`Propose at most ${MAX_RULE_CHANGES} changes at a time`);
    const source = await this.storedText();
    let changes: RuleChange[];
    try {
      const doc = loadDocument(source);
      const wanted = input.map(readWanted);
      changes = [];
      for (const [i, w] of wanted.entries()) {
        if (wanted.findIndex(o => o.op === w.op && deepEqual(o.path, w.path) && deepEqual(o.value ?? null, w.value ?? null)) !== i) {
          throw new BooksRulesError(`${w.op} ${describePath(w.path)} appears twice. Give each change once.`);
        }
        const was = valueAt(doc, w.path);
        if (w.op === 'set' && deepEqual(was, w.value)) continue;                      // already so: nothing to approve
        if (w.op === 'add' && Array.isArray(was) && was.some(x => deepEqual(x, w.value))) continue;
        changes.push({ op: w.op, path: w.path, value: w.value ?? null, was: was ?? null });
      }
      if (changes.length === 0) throw new BooksRulesError('The rules already say this: there is nothing to change');
      applyChanges(source, changes);            // the whole result must pass the checks before the owner is asked
    } catch (err) {
      if (err instanceof BooksRulesError) throw new BooksProposalError(err.message);
      throw err;
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE books_rule_proposals SET status = 'replaced', decided_at = now() WHERE conversation_id = $1 AND status = 'pending'`, [conversationId]);
      const made = await client.query<{ id: string; created_at: Date; expires_at: Date }>(
        'INSERT INTO books_rule_proposals (conversation_id, changes) VALUES ($1, $2) RETURNING id, created_at, expires_at', [conversationId, JSON.stringify(changes)]);
      await client.query('COMMIT');
      const r = made.rows[0]!;
      return { id: r.id, changes, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString() };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** The proposal waiting in this chat, if any. */
  async pending(conversationId: string): Promise<RuleProposal | null> {
    const { rows } = await this.pool.query<{ id: string; changes: RuleChange[]; created_at: Date; expires_at: Date }>(
      `SELECT id, changes, created_at, expires_at FROM books_rule_proposals WHERE conversation_id = $1 AND status = 'pending' AND expires_at > now()`,
      [conversationId]);
    const r = rows[0];
    return r ? { id: r.id, changes: r.changes, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString() } : null;
  }

  async discard(id: string, conversationId: string): Promise<void> {
    const done = await this.pool.query(
      `UPDATE books_rule_proposals SET status = 'discarded', decided_at = now() WHERE id = $1 AND conversation_id = $2 AND status = 'pending'`, [id, conversationId]);
    if (!done.rowCount) throw new BooksProposalError('That proposal is no longer waiting', 'conflict');
  }

  /** The owner's approval: every change, or none. */
  async apply(id: string, conversationId: string): Promise<{ changes: number }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('books_rules'))`);
      const found = await client.query<{ changes: RuleChange[] }>(
        `SELECT changes FROM books_rule_proposals WHERE id = $1 AND conversation_id = $2 AND status = 'pending' AND expires_at > now() FOR UPDATE`, [id, conversationId]);
      const changes = found.rows[0]?.changes;
      if (!changes) throw new BooksProposalError('That proposal is no longer waiting', 'conflict');
      const source = await this.storedText(client, true);
      let next: string;
      try {
        const doc = loadDocument(source);
        for (const c of changes) {
          if (!deepEqual(valueAt(doc, c.path) ?? null, c.was)) {
            throw new BooksProposalError(`${describePath(c.path)} has changed since this was proposed, so nothing was applied. Ask for a new proposal.`, 'conflict');
          }
        }
        next = applyChanges(source, changes);
      } catch (err) {
        if (err instanceof BooksRulesError) throw new BooksProposalError(err.message);
        throw err;
      }
      await client.query(
        `INSERT INTO books_rules (id, yaml) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET yaml = EXCLUDED.yaml, updated_at = now()`, [next]);
      await client.query(`UPDATE books_rule_proposals SET status = 'applied', decided_at = now() WHERE id = $1`, [id]);
      await client.query('COMMIT');
      return { changes: changes.length };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
