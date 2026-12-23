// What the Posting tab shows and downloads, from the server's view of each approved row (ADR-109). Pure: no network.

export type PostingState = 'posted' | 'waiting' | 'checking' | 'manual' | 'failed' | 'skipped';

export interface EntrySummary {
  entity: 'Purchase' | 'Deposit' | 'Transfer';
  date: string;
  amount: number;
  account: string;
  category: string;
  vendor: string | null;
  newVendor: boolean;
  location: string | null;
  klass: string | null;
  taxCode: string | null;
  memo: string;
  sentUnreconciled: boolean;
}

export type Preview =
  | { outcome: 'ready'; entry: EntrySummary }
  | { outcome: 'manual' | 'skipped' | 'unavailable'; reason: string };

export interface PostingRow {
  batchId: string;
  rowId: string;
  date: string;
  description: string;
  amount: string;
  account: string;
  state: PostingState;
  entity: string | null;
  qboId: string | null;
  message: string | null;
  sentUnreconciled: boolean;
  preview: Preview | null;
}

export interface PostingData {
  setup: { rules: 'ok' | 'missing' | 'invalid'; rulesProblem: string | null; quickbooks: { connected: boolean; message: string | null } };
  counts: Record<PostingState, number>;
  waiting: { ready: number; needsPerson: number; skipped: number };
  rows: PostingRow[];
}

/** What one press of Post did. */
export interface PostRun {
  posted: number; failed: number; manual: number; skipped: number; unclear: number; more: boolean; stopped: string | null;
}

/** Rows one press of Post sends, as the server limits them. */
export const POST_SLICE = 25;

export type Filter = 'all' | 'posted' | 'not_posted';

export const STATE_LABEL: Record<PostingState, string> = {
  posted: 'Posted', waiting: 'Waiting', checking: 'Checking with QuickBooks', manual: 'Enter by hand', failed: 'Failed', skipped: 'Skipped',
};

const money = (n: number): string => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** What posting a waiting row would create, in a line. */
export function entryText(e: EntrySummary): string {
  const where = e.entity === 'Transfer' ? `from ${e.account} to ${e.category}` : `${e.entity === 'Purchase' ? 'paid from' : 'into'} ${e.account}, booked to ${e.category}`;
  const vendor = e.vendor ? `, vendor ${e.vendor}${e.newVendor ? ' (new)' : ''}` : '';
  return `Would create a ${e.entity} of ${money(e.amount)} ${where}${vendor}${e.sentUnreconciled ? ' · sent unreconciled' : ''}`;
}

/** The line that says why a row is where it is: its entry, or its reason. */
export function detailText(r: PostingRow): string {
  if (r.state === 'posted') return r.qboId ? `${r.entity ?? 'Entry'} ${r.qboId} in QuickBooks` : `${r.entity ?? 'Entry'} in QuickBooks`;
  if (r.state === 'checking') return `The answer from QuickBooks was not clear${r.message ? `: ${r.message}` : ''}. It may be in QuickBooks: check there before anything is posted again.`;
  if (r.state === 'waiting') {
    const p = r.preview;
    if (!p) return 'Waiting to be posted to QuickBooks';
    return p.outcome === 'ready' ? entryText(p.entry) : p.reason;
  }
  return r.message ?? '';
}

export function visible(rows: PostingRow[], filter: Filter): PostingRow[] {
  if (filter === 'posted') return rows.filter(r => r.state === 'posted');
  if (filter === 'not_posted') return rows.filter(r => r.state !== 'posted');
  return rows;
}

/** A spreadsheet reads a cell that starts with one of these as a formula: bank text must not be able to be one. */
const FORMULA_START = /^[=+\-@\t\r]/;

function cell(value: string, text: boolean): string {
  const safe = text && FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(rows: PostingRow[]): string {
  const head = ['Date', 'Description', 'Amount', 'Account', 'State', 'Details'];
  const lines = rows.map(r => [cell(r.date, false), cell(r.description, true), cell(r.amount, false), cell(r.account, true), STATE_LABEL[r.state], cell(detailText(r), true)].join(','));
  return [head.join(','), ...lines].join('\r\n') + '\r\n';
}

/** One line saying what a press of Post did. */
export function runText(run: PostRun): string {
  const parts = [`Posted ${run.posted}`];
  if (run.failed) parts.push(`${run.failed} refused by QuickBooks`);
  if (run.manual) parts.push(`${run.manual} to enter by hand`);
  if (run.skipped) parts.push(`${run.skipped} already in QuickBooks`);
  if (run.unclear) parts.push(`${run.unclear} with no clear answer (check them)`);
  let text = `${parts.join(' · ')}.`;
  if (run.stopped) text += ` Stopped early: ${run.stopped}. The rows not reached are still waiting.`;
  else if (run.more) text += ' More are waiting: press Post again.';
  return text;
}
