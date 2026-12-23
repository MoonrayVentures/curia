// posting-view.ts — what happened to each approved row, and what posting each waiting row would do (ADR-109, stage 2).
// It reads the rows, the rules and QuickBooks, and writes nothing anywhere: a row is only ever sent to QuickBooks by a
// later stage. Every row says where it stands, with the reason: posted (with its QuickBooks entry), waiting, enter by hand,
// failed, or skipped.

import type { Logger } from '../../logger.js';
import { QboAuthError } from '../../quickbooks/qbo-connection.js';
import type { BatchStore, PostingRowRecord } from '../batch-store.js';
import type { QboQueryPort } from '../qbo-balances.js';
import { BooksRulesError, type BooksRules } from '../rules/books-rules.js';
import type { BooksRulesStore } from '../rules/books-rules-store.js';
import { planRow, type EntrySummary } from './build-entry.js';
import { QboRefs, loadRefData } from './qbo-refs.js';

/** `checking`: an attempt to post it has no clear answer, so the entry may be in QuickBooks. */
export type PostingState = 'posted' | 'waiting' | 'checking' | 'manual' | 'failed' | 'skipped';

/** What posting a waiting row would do. `unavailable` when the rules or QuickBooks could not be read. */
export type Preview =
  | { outcome: 'ready'; entry: EntrySummary }
  | { outcome: 'manual' | 'skipped' | 'unavailable'; reason: string };

export interface PostingRowView {
  batchId: string;
  rowId: string;
  date: string;
  description: string;
  amount: string;
  account: string;
  state: PostingState;
  /** Posted: the QuickBooks entry. */
  entity: string | null;
  qboId: string | null;
  /** Failed, enter by hand or skipped: why, as the poster or the preview said it. */
  message: string | null;
  sentUnreconciled: boolean;
  /** Waiting only. */
  preview: Preview | null;
}

export interface PostingSetup {
  rules: 'ok' | 'missing' | 'invalid';
  /** Why the rules cannot be used. */
  rulesProblem: string | null;
  quickbooks: { connected: boolean; message: string | null };
}

export interface PostingViewResult {
  setup: PostingSetup;
  counts: Record<PostingState, number>;
  /** Of the waiting rows: how many posting would create an entry for, and how many need a person first. */
  waiting: { ready: number; needsPerson: number; skipped: number };
  rows: PostingRowView[];
}

export interface PostingViewDeps {
  batches: Pick<BatchStore, 'postingRows'>;
  rules: Pick<BooksRulesStore, 'rules'>;
  /** The shared QuickBooks connection; null when it is not set up. */
  qbo: QboQueryPort | null;
  logger: Logger;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

function stateOf(r: PostingRowRecord): PostingState {
  switch (r.result?.status) {
    case 'posted': return 'posted';
    case 'failed': return 'failed';
    case 'manual': return 'manual';
    case 'skipped': return 'skipped';
    default:
      // An entry recorded as made whose row has not caught up yet is posted; one with no clear answer is being checked.
      if (r.attempt?.status === 'posted') return 'posted';
      return r.attempt ? 'checking' : 'waiting';
  }
}

export class PostingView {
  constructor(private readonly deps: PostingViewDeps) {}

  async view(): Promise<PostingViewResult> {
    const records = await this.deps.batches.postingRows();
    const waitingRows = records.filter(r => stateOf(r) === 'waiting');

    let rules: BooksRules | null = null;
    const setup: PostingSetup = { rules: 'ok', rulesProblem: null, quickbooks: { connected: true, message: null } };
    try {
      rules = await this.deps.rules.rules();
      if (!rules) { setup.rules = 'missing'; setup.rulesProblem = 'The books rules are empty: add them on the Rules tab'; }
    } catch (err) {
      if (!(err instanceof BooksRulesError)) throw err;
      setup.rules = 'invalid';
      setup.rulesProblem = err.message;
    }

    let refs: QboRefs | null = null;
    if (waitingRows.length > 0 && rules) {
      if (!this.deps.qbo) {
        setup.quickbooks = { connected: false, message: 'QuickBooks is not set up' };
      } else {
        try {
          refs = new QboRefs(await loadRefData(this.deps.qbo));
        } catch (err) {
          setup.quickbooks = { connected: false, message: err instanceof QboAuthError ? err.message : 'QuickBooks could not be read just now' };
          if (!(err instanceof QboAuthError)) this.deps.logger.warn({ err }, 'books: posting view could not read QuickBooks');
        }
      }
    }

    const unavailable = (): string =>
      setup.rules !== 'ok' ? setup.rulesProblem! : setup.quickbooks.message ?? 'QuickBooks could not be read just now';

    const counts: Record<PostingState, number> = { posted: 0, waiting: 0, checking: 0, manual: 0, failed: 0, skipped: 0 };
    const waiting = { ready: 0, needsPerson: 0, skipped: 0 };
    const rows = records.map((r): PostingRowView => {
      const state = stateOf(r);
      counts[state] += 1;
      let preview: Preview | null = null;
      if (state === 'waiting') {
        if (rules && refs) {
          // `unreconciled` is the owner's choice, kept beside the row: it is set here from the record, never from the pushed data.
          const plan = planRow(r.unreconciled ? { ...r.row, unreconciled: r.unreconciled } : r.row, refs, rules);
          preview = plan.kind === 'entry' ? { outcome: 'ready', entry: plan.summary } : { outcome: plan.kind, reason: plan.reason };
          if (plan.kind === 'entry') waiting.ready += 1;
          else if (plan.kind === 'manual') waiting.needsPerson += 1;
          else waiting.skipped += 1;
        } else {
          preview = { outcome: 'unavailable', reason: unavailable() };
        }
      }
      return {
        batchId: r.batch_id, rowId: r.row_id, date: text(r.row['date']), description: text(r.row['description']), amount: text(r.row['amount']),
        account: text(r.row['account']), state, entity: r.result?.entity ?? r.attempt?.entity ?? null, qboId: r.result?.qbo_id ?? r.attempt?.qbo_id ?? null,
        message: r.result?.message ?? (state === 'checking' ? r.attempt?.problem ?? null : null),
        sentUnreconciled: Array.isArray(r.unreconciled) && r.unreconciled.length > 0, preview,
      };
    });
    return { setup, counts, waiting, rows };
  }
}
