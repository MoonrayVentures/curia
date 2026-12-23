// posting-sender.ts — the only code that writes bank rows to QuickBooks (ADR-109, stage 3). It posts nothing but a Purchase, a
// Deposit or a Transfer for a row the owner approved, when the owner presses Post, and a Vendor only when that row needs one.
//
// Nothing may be created twice. As in expense reports (ADR-077): QuickBooks is searched for the row's memo before anything is
// written, so an entry an earlier try made is found and recorded, not made again; an attempt is saved before QuickBooks is
// called; the write has a time limit and carries the row's own request id; and what comes back is compared with what was sent.
// When the answer is unclear the attempt is kept, to be checked, never assumed and never resent: a row with an attempt is not
// offered again. A refusal is believed only after QuickBooks has been searched once more. Everything about an attempt belongs
// to the QuickBooks company it was sent to, and is left alone while Curia is connected to another.

import type { Logger } from '../../logger.js';
import { QboApiError, QboAuthError } from '../../quickbooks/qbo-connection.js';
import type { BatchStore, ResultStatus } from '../batch-store.js';
import type { QboQueryPort } from '../qbo-balances.js';
import { queryAll } from '../qbo-lines.js';
import { BooksRulesError, type BooksRules } from '../rules/books-rules.js';
import type { BooksRulesStore } from '../rules/books-rules-store.js';
import { planRow, type EntityKind, type Plan } from './build-entry.js';
import { QboRefs, loadRefData } from './qbo-refs.js';
import { requestIdFor, type SendStore } from './send-store.js';

/** A write is abandoned after this long. */
export const WRITE_LIMIT_MS = 60_000;
/** An attempt with no answer can be dropped only after this long, well past the end of its write. */
export const SETTLE_MS = 2 * 60_000;
/** Rows posted by one press of Post. */
export const POST_SLICE = 25;

const ENTITIES: readonly EntityKind[] = ['Purchase', 'Deposit', 'Transfer'];
const OTHER_COMPANY = 'This was sent to another QuickBooks company: reconnect that company to work with it';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The owner asked for something that cannot be done now. The message is safe to show them. */
export class SendError extends Error {
  constructor(message: string, readonly kind: 'invalid' | 'conflict' = 'conflict') {
    super(message);
  }
}

/** The slice of the QuickBooks connection this needs. */
export interface QboWritePort extends QboQueryPort {
  api(method: 'GET' | 'POST', path: string, params?: Record<string, string>, body?: unknown, signal?: AbortSignal): Promise<unknown>;
  status(): Promise<{ realmId?: string | null }>;
}

export interface SenderDeps {
  batches: Pick<BatchStore, 'claimForPosting' | 'recordResults' | 'getPostingRow'>;
  sends: Pick<SendStore, 'begin' | 'get' | 'posted' | 'unclear' | 'remove' | 'postedWithoutResult'>;
  rules: Pick<BooksRulesStore, 'rules'>;
  qbo: QboWritePort;
  logger: Logger;
  now?: () => Date;
}

export interface PostRun {
  posted: number;
  /** Refused by QuickBooks, or by the checks: back with the owner, with the reason. */
  failed: number;
  manual: number;
  skipped: number;
  /** No usable answer: the entry may be in QuickBooks. Check these. */
  unclear: number;
  /** There may be more waiting than this press posted. */
  more: boolean;
  /** Why the run stopped early, if it did. Rows it did not reach are still waiting. */
  stopped: string | null;
}

interface Found { entity: EntityKind; id: string }
interface Context { rules: BooksRules; refs: QboRefs; company: string | null; run: PostRun; vendors: Map<string, string> }
interface QboEntry { Id?: string; TxnDate?: string; PrivateNote?: string; TotalAmt?: number; Amount?: number }

const message = (err: unknown): string => (err instanceof Error ? err.message : 'No answer').slice(0, 300);

export class PostingSender {
  private running = false;

  constructor(private readonly deps: SenderDeps) {}

  // -- reading the ground ----------------------------------------------------------------------------------------

  private async rules(): Promise<BooksRules> {
    try {
      const rules = await this.deps.rules.rules();
      if (!rules) throw new SendError('The books rules are empty: add them on the Rules tab', 'invalid');
      return rules;
    } catch (err) {
      if (err instanceof BooksRulesError) throw new SendError(err.message, 'invalid');
      throw err;
    }
  }

  private async company(): Promise<string | null> {
    try {
      return (await this.deps.qbo.status()).realmId ?? null;
    } catch (err) {
      if (err instanceof QboAuthError) throw new SendError(err.message);
      throw new SendError('QuickBooks could not be read just now: nothing was sent');
    }
  }

  private async sameCompany(sent: string | null): Promise<void> {
    const now = await this.company();
    if (sent !== null && now !== null && sent !== now) throw new SendError(OTHER_COMPANY);
  }

  /**
   * The entry QuickBooks already holds for a row, found by the memo this module wrote on it. Only entries on the row's date are
   * read, and the memo must be this row's exactly (so "Row 12" is not "Row 123"). The date is checked here because it goes into
   * the query: it comes from a bank file.
   */
  private async find(date: string, memoBase: string): Promise<Found | null> {
    if (!ISO_DATE.test(date)) throw new SendError('The row\'s date is not YYYY-MM-DD, so QuickBooks cannot be searched for it', 'invalid');
    for (const entity of ENTITIES) {
      const entries = await queryAll<QboEntry>(this.deps.qbo, entity, ` where TxnDate = '${date}'`);
      const hit = entries.find(e => typeof e.PrivateNote === 'string' && e.PrivateNote.startsWith(memoBase)
        && (e.PrivateNote.length === memoBase.length || e.PrivateNote.startsWith(' – ', memoBase.length)) && e.Id);
      if (hit) return { entity, id: hit.Id! };
    }
    return null;
  }

  // -- recording ------------------------------------------------------------------------------------------------

  private async record(batchId: string, rowId: string, status: ResultStatus, extra: { entity?: string; qbo_id?: string; message?: string } = {}): Promise<void> {
    await this.deps.batches.recordResults(batchId, { [rowId]: { status, ...extra } });
  }

  /** The entry is in QuickBooks: the attempt and the row both say so. */
  private async settle(batchId: string, rowId: string, entity: string, qboId: string): Promise<void> {
    await this.deps.sends.posted(batchId, rowId, qboId);
    await this.record(batchId, rowId, 'posted', { entity, qbo_id: qboId });
  }

  // -- a press of Post -------------------------------------------------------------------------------------------

  /** Posts the next approved rows. Throws SendError when it cannot start; otherwise says what happened to each. */
  async post(): Promise<PostRun> {
    if (this.running) throw new SendError('A posting run is already in progress');
    this.running = true;
    try {
      const rules = await this.rules();
      const company = await this.company();
      let refs: QboRefs;
      try {
        refs = new QboRefs(await loadRefData(this.deps.qbo));
      } catch (err) {
        if (err instanceof QboAuthError) throw new SendError(err.message);
        this.deps.logger.warn({ err }, 'books: posting could not read QuickBooks');
        throw new SendError('QuickBooks could not be read just now: nothing was sent');
      }
      await this.reconcile();

      const run: PostRun = { posted: 0, failed: 0, manual: 0, skipped: 0, unclear: 0, more: false, stopped: null };
      const rows = await this.deps.batches.claimForPosting(POST_SLICE);
      const ctx: Context = { rules, refs, company, run, vendors: new Map() };
      for (const r of rows) {
        try {
          await this.sendOne(r.batch_id, r.row_id, r.row, ctx);
        } catch (err) {
          if (err instanceof SendError || err instanceof QboAuthError) {
            // Nothing more can be posted: the rows not reached stay waiting.
            run.stopped = err.message;
            break;
          }
          throw err;
        }
      }
      run.more = run.stopped === null && rows.length === POST_SLICE;
      this.deps.logger.info({ ...run }, 'books: posting run finished');
      return run;
    } finally {
      this.running = false;
    }
  }

  /** An entry recorded as made, whose row never got its result (a crash between the two): the row is brought up to date. */
  private async reconcile(): Promise<void> {
    for (const s of await this.deps.sends.postedWithoutResult()) {
      await this.record(s.batch_id, s.row_id, 'posted', { entity: s.entity, qbo_id: s.qbo_id ?? '' });
    }
  }

  private async sendOne(batchId: string, rowId: string, row: Record<string, unknown>, ctx: Context): Promise<void> {
    const plan: Plan = planRow(row, ctx.refs, ctx.rules);
    if (plan.kind === 'skipped') { await this.record(batchId, rowId, 'skipped', { message: plan.reason }); ctx.run.skipped += 1; return; }
    if (plan.kind === 'manual') { await this.record(batchId, rowId, 'manual', { message: plan.reason }); ctx.run.manual += 1; return; }

    const memoBase = ctx.rules.posting.memo.replace('{id}', rowId);
    // Already in QuickBooks, from an earlier try that was never recorded here: record it, write nothing. If QuickBooks cannot
    // be searched, nothing is written.
    let found: Found | null;
    try {
      found = await this.find(plan.summary.date, memoBase);
    } catch (err) {
      if (err instanceof SendError || err instanceof QboAuthError) throw err;
      this.deps.logger.warn({ err }, 'books: could not search QuickBooks before posting');
      throw new SendError('QuickBooks could not be read just now: the rows left were not sent');
    }
    if (found) {
      await this.deps.sends.begin(batchId, rowId, found.entity, plan.payload, ctx.company);
      await this.settle(batchId, rowId, found.entity, found.id);
      ctx.run.posted += 1;
      return;
    }

    let payload = plan.payload;
    if (plan.vendorToCreate !== null) {
      const vendor = await this.vendor(plan.vendorToCreate, ctx);
      if (typeof vendor === 'string') { await this.record(batchId, rowId, 'failed', { message: vendor }); ctx.run.failed += 1; return; }
      payload = { ...payload, EntityRef: { value: vendor.id, type: 'Vendor' } };
    }

    // The attempt is saved before QuickBooks is called.
    if (!(await this.deps.sends.begin(batchId, rowId, plan.entity, payload, ctx.company))) return;
    await this.write(batchId, rowId, plan, payload, memoBase, ctx);
  }

  /** The vendor's id, created if it does not exist, or the reason it could not be. A vendor is made only for a row about to be posted. */
  private async vendor(name: string, ctx: Context): Promise<{ id: string } | string> {
    const key = name.toLowerCase();
    const known = ctx.vendors.get(key);
    if (known) return { id: known };
    try {
      const reply = await this.deps.qbo.api('POST', 'vendor', { requestid: requestIdFor(`vendor-${key}`) }, { DisplayName: name.slice(0, 100) }, AbortSignal.timeout(WRITE_LIMIT_MS)) as { Vendor?: { Id?: string } };
      const id = reply.Vendor?.Id;
      if (!id) return 'QuickBooks did not return the new vendor';
      ctx.vendors.set(key, id);
      return { id };
    } catch (err) {
      if (err instanceof QboAuthError) throw err;
      // A name QuickBooks already has (a vendor made since the list was read) is found rather than refused.
      try {
        const again = new QboRefs(await loadRefData(this.deps.qbo)).vendor(name);
        if (again) { ctx.vendors.set(key, again); return { id: again }; }
      } catch (readErr) {
        if (readErr instanceof QboAuthError) throw readErr;
      }
      return `Could not create the vendor "${name.slice(0, 60)}": ${message(err)}`;
    }
  }

  private async write(batchId: string, rowId: string, plan: Extract<Plan, { kind: 'entry' }>, payload: Record<string, unknown>, memoBase: string, ctx: Context): Promise<void> {
    const { sends } = this.deps;
    let entry: QboEntry | undefined;
    try {
      // The only write: this entry, carrying the row's own request id.
      const reply = await this.deps.qbo.api('POST', plan.entity.toLowerCase(), { requestid: requestIdFor(rowId) }, payload, AbortSignal.timeout(WRITE_LIMIT_MS));
      entry = (reply as Record<string, QboEntry | undefined>)[plan.entity];
    } catch (err) {
      if (err instanceof QboAuthError) { await sends.remove(batchId, rowId); throw err; }       // refused before anything was made
      this.deps.logger.warn({ err, entity: plan.entity }, 'books: posting to QuickBooks failed');
      // A timeout, a conflict or "too many requests" does not say the entry was not made.
      const refused = err instanceof QboApiError && err.status >= 400 && err.status < 500 && ![408, 409, 429].includes(err.status);
      if (!refused) { await sends.unclear(batchId, rowId, message(err)); ctx.run.unclear += 1; return; }
      // A refusal can follow a try that did get through, so look once more before believing nothing was made.
      let made: Found | null;
      try {
        made = await this.find(plan.summary.date, memoBase);
      } catch (searchErr) {
        this.deps.logger.warn({ err: searchErr }, 'books: could not search QuickBooks after a refusal');
        await sends.unclear(batchId, rowId, message(err));
        ctx.run.unclear += 1;
        return;
      }
      if (made) { await this.settle(batchId, rowId, made.entity, made.id); ctx.run.posted += 1; return; }
      await sends.remove(batchId, rowId);
      await this.record(batchId, rowId, 'failed', { message: `QuickBooks refused it, so nothing was created. ${message(err)}` });
      ctx.run.failed += 1;
      return;
    }
    if (!entry?.Id) { await sends.unclear(batchId, rowId, 'QuickBooks answered without the new entry'); ctx.run.unclear += 1; return; }
    const problem = this.mismatch(plan, payload, entry);
    if (problem) { await sends.unclear(batchId, rowId, `In QuickBooks as ${plan.entity} ${entry.Id}, but ${problem}`); ctx.run.unclear += 1; return; }
    await this.settle(batchId, rowId, plan.entity, entry.Id);
    ctx.run.posted += 1;
  }

  /** What QuickBooks answered with, against what was sent. Only what it states is compared. */
  private mismatch(plan: Extract<Plan, { kind: 'entry' }>, payload: Record<string, unknown>, entry: QboEntry): string | null {
    if (entry.TxnDate !== undefined && entry.TxnDate !== payload['TxnDate']) return `its date is ${entry.TxnDate}, not ${String(payload['TxnDate'])}`;
    const amount = plan.entity === 'Transfer' ? entry.Amount : entry.TotalAmt;
    if (typeof amount === 'number' && Math.abs(amount - plan.summary.amount) > 0.005) return `its amount is ${amount}, not ${plan.summary.amount}`;
    return null;
  }

  // -- afterwards ------------------------------------------------------------------------------------------------

  private async waiting(batchId: string, rowId: string) {
    const attempt = await this.deps.sends.get(batchId, rowId);
    if (!attempt || attempt.status === 'posted') throw new SendError('There is nothing to check');
    await this.sameCompany(attempt.company_id);
    const row = await this.deps.batches.getPostingRow(batchId, rowId);
    const rules = await this.rules();
    if (!row) throw new SendError('That row is no longer in the batch');
    const memoBase = rules.posting.memo.replace('{id}', rowId);
    const date = typeof row['date'] === 'string' ? row['date'] : '';
    return { attempt, memoBase, date };
  }

  /** Looks in QuickBooks for an attempt with no recorded answer. */
  async check(batchId: string, rowId: string): Promise<{ outcome: 'posted' | 'not_found' }> {
    const { memoBase, date } = await this.waiting(batchId, rowId);
    const found = await this.read(() => this.find(date, memoBase));
    if (found) { await this.settle(batchId, rowId, found.entity, found.id); return { outcome: 'posted' }; }
    await this.deps.sends.unclear(batchId, rowId, 'Not found in QuickBooks. Look there too, then drop this attempt to post it again');
    return { outcome: 'not_found' };
  }

  /**
   * Forgets an attempt QuickBooks does not hold, so the row is posted afresh (with the same request id). Nothing in QuickBooks is
   * touched. Only after the try has had time to answer, and only if QuickBooks is searched once more and does not have it.
   */
  async drop(batchId: string, rowId: string): Promise<void> {
    const { attempt, memoBase, date } = await this.waiting(batchId, rowId);
    const now = (this.deps.now ?? (() => new Date()))();
    if (now.getTime() - attempt.attempted_at.getTime() < SETTLE_MS) throw new SendError('Give the try two minutes to answer, then drop it');
    const found = await this.read(() => this.find(date, memoBase));
    if (found) {
      await this.settle(batchId, rowId, found.entity, found.id);
      throw new SendError('It is in QuickBooks, and is now recorded here');
    }
    await this.deps.sends.remove(batchId, rowId);
  }

  private async read<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof SendError) throw err;
      if (err instanceof QboAuthError) throw new SendError(err.message);
      this.deps.logger.warn({ err }, 'books: could not search QuickBooks');
      throw new SendError('QuickBooks could not be read just now');
    }
  }
}
