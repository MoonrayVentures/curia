// The only code that writes bank rows to QuickBooks. These tests make a fake QuickBooks fail the ways a real one can (time out
// after making the entry, refuse after making it, answer with the wrong amount, lose authorization) and check that nothing is
// ever made twice and nothing is assumed.
import { describe, it, expect } from 'vitest';
import { parseBooksRules } from '../../../src/books/rules/books-rules.js';
import { PostingSender, POST_SLICE, SETTLE_MS, SendError } from '../../../src/books/posting/posting-sender.js';
import { requestIdFor, type SendRecord } from '../../../src/books/posting/send-store.js';
import { QboApiError, QboAuthError } from '../../../src/quickbooks/qbo-connection.js';
import { createSilentLogger } from '../../../src/logger.js';

const RULES = parseBooksRules(`
accounts:
  - { id: chequing-1, qbo_account: Chequing, kind: chequing }
  - { id: card-1, qbo_account: "Invented Card (1)", kind: card }
posting:
  balance_sheet_account_types: [Bank, Credit Card]
  memo: "From bank download – Row {id}"
`);

const REF: Record<string, Array<Record<string, unknown>>> = {
  Account: [
    { Id: '1', Name: 'Chequing', FullyQualifiedName: 'Chequing', AccountType: 'Bank' },
    { Id: '2', Name: 'Invented Card (1)', FullyQualifiedName: 'Invented Card (1)', AccountType: 'Credit Card' },
    { Id: '3', Name: 'Software', FullyQualifiedName: 'Software', AccountType: 'Expense' },
  ],
  Class: [], Department: [], TaxCode: [{ Id: '42', Name: 'Out of Scope' }], Vendor: [{ Id: '50', DisplayName: 'Canva' }],
};

type Script = 'timeout-after-making' | 'refuse' | 'refuse-after-making' | 'no-id' | 'wrong-amount' | 'auth' | 'timeout';
interface Made { entity: string; Id: string; TxnDate: string; PrivateNote: string; TotalAmt: number; Amount: number }

class World {
  events: string[] = [];
  made: Made[] = [];
  vendors = [...REF['Vendor']!];
  script = new Map<string, Script>();
  vendorScript: 'ok' | 'duplicate' = 'ok';
  realm = 'realm-1';
  unreadable = false;
  private n = 100;
  rows = new Map<string, { batch_id: string; row_id: string; row: Record<string, unknown>; decision: string; result: Record<string, unknown> | null }>();
  attempts = new Map<string, SendRecord & { payload: unknown }>();
  now = new Date('2026-12-22T12:00:00Z');

  add(rowId: string, over: Record<string, unknown> = {}, batch = 'b1') {
    this.rows.set(`${batch}/${rowId}`, { batch_id: batch, row_id: rowId, decision: 'approved', result: null, row: {
      id: rowId, account: 'card-1', date: '2026-11-02', amount: '-19.00', description: 'CANVA', category: 'Software', tax_code: 'Out of Scope',
      location: '', flags: [], qbo_status: 'MISSING', ...over,
    } });
  }
  result = (rowId: string, batch = 'b1') => this.rows.get(`${batch}/${rowId}`)!.result;
  entryFor = (rowId: string) => this.made.filter(m => m.PrivateNote.startsWith(`From bank download – Row ${rowId}`));

  qbo = {
    status: async () => { if (this.realm === 'AUTH') throw new QboAuthError('QuickBooks is not set up'); return { realmId: this.realm }; },
    api: async (method: string, path: string, params: Record<string, string> = {}, body?: unknown): Promise<unknown> => {
      if (method === 'GET') {
        if (this.unreadable) throw new Error('connect ECONNREFUSED 10.0.0.1');
        const q = params['query'] ?? '';
        const entity = /from (\w+)/.exec(q)![1]!;
        if (['Purchase', 'Deposit', 'Transfer'].includes(entity)) {
          const date = /TxnDate = '([^']*)'/.exec(q)?.[1];
          return { QueryResponse: { [entity]: this.made.filter(m => m.entity === entity && (date === undefined || m.TxnDate === date)).map(m => ({ Id: m.Id, TxnDate: m.TxnDate, PrivateNote: m.PrivateNote, TotalAmt: m.TotalAmt })) } };
        }
        return { QueryResponse: { [entity]: entity === 'Vendor' ? this.vendors : REF[entity] } };
      }
      if (path === 'vendor') {
        this.events.push('vendor');
        if (this.vendorScript === 'duplicate') { this.vendors.push({ Id: '99', DisplayName: (body as { DisplayName: string }).DisplayName }); throw new QboApiError(400, 'Duplicate Name Exists Error'); }
        const v = { Id: String(++this.n), DisplayName: (body as { DisplayName: string }).DisplayName };
        this.vendors.push(v);
        return { Vendor: v };
      }
      const entity = path.charAt(0).toUpperCase() + path.slice(1);
      const requestId = params['requestid']!;
      this.events.push(`write:${requestId}`);
      expect(this.attempts.size).toBeGreaterThan(0);                 // the attempt was saved before this call
      const script = this.script.get(requestId);
      const b = body as { TxnDate: string; PrivateNote: string; Line?: Array<{ Amount: number }>; Amount?: number };
      const amount = b.Amount ?? b.Line![0]!.Amount;
      const make = (): Made => { const m = { entity, Id: String(++this.n), TxnDate: b.TxnDate, PrivateNote: b.PrivateNote, TotalAmt: amount, Amount: amount }; this.made.push(m); return m; };
      if (script === 'auth') throw new QboAuthError('QuickBooks rejected the access token after a refresh: press Connect again');
      if (script === 'refuse') throw new QboApiError(400, 'Business Validation Error');
      if (script === 'timeout') throw new DOMException('The operation timed out', 'TimeoutError');
      if (script === 'timeout-after-making') { make(); throw new DOMException('The operation timed out', 'TimeoutError'); }
      if (script === 'refuse-after-making') { make(); throw new QboApiError(422, 'Stale object'); }
      const m = make();
      if (script === 'no-id') return { [entity]: {} };
      if (script === 'wrong-amount') return { [entity]: { Id: m.Id, TxnDate: m.TxnDate, TotalAmt: amount + 1, Amount: amount + 1 } };
      return { [entity]: { Id: m.Id, TxnDate: m.TxnDate, TotalAmt: amount, Amount: amount } };
    },
  };

  batches = {
    claimForPosting: async (limit: number) => [...this.rows.values()]
      .filter(r => r.decision === 'approved' && r.result === null && !this.attempts.has(`${r.batch_id}/${r.row_id}`)).slice(0, limit)
      .map(r => ({ batch_id: r.batch_id, row_id: r.row_id, row: r.row })),
    recordResults: async (batch: string, results: Record<string, Record<string, unknown>>) => {
      for (const [id, res] of Object.entries(results)) {
        const r = this.rows.get(`${batch}/${id}`)!;
        r.result = res;
        if (res['status'] === 'failed' || res['status'] === 'manual') r.decision = 'pending';
        this.events.push(`result:${id}:${String(res['status'])}`);
      }
      return { recorded: Object.keys(results).length, ignored: [] };
    },
    getPostingRow: async (batch: string, id: string) => this.rows.get(`${batch}/${id}`)?.row ?? null,
  };

  sends = {
    begin: async (batch: string, id: string, entity: string, payload: unknown, company: string | null) => {
      const key = `${batch}/${id}`;
      if (this.attempts.has(key)) return false;
      this.events.push(`attempt:${id}`);
      this.attempts.set(key, { batch_id: batch, row_id: id, request_id: requestIdFor(id), entity: entity as never, status: 'sending', company_id: company, qbo_id: null, problem: null, attempted_at: new Date(this.now), payload });
      return true;
    },
    get: async (batch: string, id: string) => this.attempts.get(`${batch}/${id}`) ?? null,
    posted: async (batch: string, id: string, qbo: string) => { const a = this.attempts.get(`${batch}/${id}`)!; a.status = 'posted'; a.qbo_id = qbo; },
    unclear: async (batch: string, id: string, problem: string) => { const a = this.attempts.get(`${batch}/${id}`)!; if (a.status !== 'posted') { a.status = 'unclear'; a.problem = problem; } },
    remove: async (batch: string, id: string) => { const a = this.attempts.get(`${batch}/${id}`); if (a && a.status !== 'posted') this.attempts.delete(`${batch}/${id}`); },
    postedWithoutResult: async () => [...this.attempts.values()].filter(a => a.status === 'posted' && this.rows.get(`${a.batch_id}/${a.row_id}`)!.result === null)
      .map(a => ({ batch_id: a.batch_id, row_id: a.row_id, entity: a.entity, qbo_id: a.qbo_id })),
  };

  sender(rules: unknown = RULES) {
    return new PostingSender({
      batches: this.batches as never, sends: this.sends as never, rules: { rules: async () => rules as never }, qbo: this.qbo as never,
      logger: createSilentLogger(), now: () => this.now,
    });
  }
}

describe('posting a row', () => {
  it('saves the attempt, then writes with the row\'s own request id, then records the entry on the row', async () => {
    const w = new World();
    w.add('r1', { description: 'NEW VENDOR LTD' });
    const run = await w.sender().post();
    expect(run).toMatchObject({ posted: 1, failed: 0, unclear: 0, manual: 0, skipped: 0, more: false, stopped: null });
    // the vendor is created before the attempt (it is not the entry); the attempt is saved before the entry is written
    expect(w.events).toEqual(['vendor', 'attempt:r1', 'write:r1', 'result:r1:posted']);
    const entry = w.entryFor('r1')[0]!;
    expect(entry).toMatchObject({ entity: 'Purchase', TxnDate: '2026-11-02', PrivateNote: 'From bank download – Row r1' });
    expect(w.result('r1')).toEqual({ status: 'posted', entity: 'Purchase', qbo_id: entry.Id });
    expect(w.attempts.get('b1/r1')).toMatchObject({ status: 'posted', qbo_id: entry.Id, company_id: 'realm-1' });
  });

  it('creates a new vendor once for rows that share it, and reuses an existing one', async () => {
    const w = new World();
    w.add('a', { description: 'NEW VENDOR LTD' });
    w.add('b', { description: 'NEW VENDOR LTD' });
    w.add('c', { description: 'canva' });
    await w.sender().post();
    expect(w.events.filter(e => e === 'vendor')).toHaveLength(1);
    expect(w.made).toHaveLength(3);
  });

  it('does not offer a row twice: posting again makes nothing', async () => {
    const w = new World();
    w.add('r1');
    await w.sender().post();
    const second = await w.sender().post();
    expect(second).toMatchObject({ posted: 0 });
    expect(w.made).toHaveLength(1);
  });

  it('sends nothing for a row that needs a person or is already in QuickBooks, and says why', async () => {
    const w = new World();
    w.add('hand', { category: '' });
    w.add('booked', { qbo_status: 'already booked' });
    const run = await w.sender().post();
    expect(run).toMatchObject({ posted: 0, manual: 1, skipped: 1 });
    expect(w.made).toEqual([]);
    expect(w.attempts.size).toBe(0);
    expect(w.result('hand')).toEqual({ status: 'manual', message: 'no category' });
    expect(w.result('booked')).toEqual({ status: 'skipped', message: 'already in QuickBooks' });
  });

  it('posts at most one slice per press and says there may be more', async () => {
    const w = new World();
    for (let i = 0; i < POST_SLICE + 3; i += 1) w.add(`r${String(i).padStart(3, '0')}`);
    const run = await w.sender().post();
    expect(run).toMatchObject({ posted: POST_SLICE, more: true });
    expect(w.made).toHaveLength(POST_SLICE);
  });
});

describe('when the answer is not clear', () => {
  it('a timeout is not "not made": the attempt is kept as unclear, the row is not failed, and it is never resent', async () => {
    const w = new World();
    w.add('r1');
    w.script.set('r1', 'timeout-after-making');
    const run = await w.sender().post();
    expect(run).toMatchObject({ posted: 0, unclear: 1, failed: 0 });
    expect(w.attempts.get('b1/r1')).toMatchObject({ status: 'unclear' });
    expect(w.result('r1')).toBeNull();
    await w.sender().post();
    await w.sender().post();
    expect(w.made).toHaveLength(1);                         // the entry it made is the only one
  });

  it('checking finds the entry the timed-out try made, and records it without writing', async () => {
    const w = new World();
    w.add('r1');
    w.script.set('r1', 'timeout-after-making');
    await w.sender().post();
    expect(await w.sender().check('b1', 'r1')).toEqual({ outcome: 'posted' });
    expect(w.result('r1')).toMatchObject({ status: 'posted', qbo_id: w.made[0]!.Id });
    expect(w.attempts.get('b1/r1')!.status).toBe('posted');
    expect(w.made).toHaveLength(1);
  });

  it('checking an attempt QuickBooks does not hold says so and keeps it; dropping waits for the try to settle, then frees the row', async () => {
    const w = new World();
    w.add('r1');
    w.script.set('r1', 'timeout');                          // never reached QuickBooks
    await w.sender().post();
    expect(await w.sender().check('b1', 'r1')).toEqual({ outcome: 'not_found' });
    expect(w.attempts.get('b1/r1')!.problem).toMatch(/Not found in QuickBooks/);
    await expect(w.sender().drop('b1', 'r1')).rejects.toThrow(/two minutes/);
    w.now = new Date(w.now.getTime() + SETTLE_MS + 1000);
    await w.sender().drop('b1', 'r1');
    expect(w.attempts.has('b1/r1')).toBe(false);
    w.script.delete('r1');
    expect(await w.sender().post()).toMatchObject({ posted: 1 });         // the same request id, so QuickBooks can recognise it
    expect(w.made).toHaveLength(1);
  });

  it('dropping finds an entry that did arrive late, records it, and refuses to drop', async () => {
    const w = new World();
    w.add('r1');
    w.script.set('r1', 'timeout-after-making');
    await w.sender().post();
    w.now = new Date(w.now.getTime() + SETTLE_MS + 1000);
    await expect(w.sender().drop('b1', 'r1')).rejects.toThrow(/in QuickBooks, and is now recorded/);
    expect(w.result('r1')).toMatchObject({ status: 'posted' });
  });

  it('an answer without the new entry, or with a different amount, is kept as unclear and not recorded as posted', async () => {
    const w = new World();
    w.add('a');
    w.add('b');
    w.script.set('a', 'no-id');
    w.script.set('b', 'wrong-amount');
    const run = await w.sender().post();
    expect(run).toMatchObject({ posted: 0, unclear: 2 });
    expect(w.attempts.get('b1/a')!.problem).toMatch(/without the new entry/);
    expect(w.attempts.get('b1/b')!.problem).toMatch(/but its amount is 20, not 19/);
    expect(w.result('a')).toBeNull();
    expect(w.result('b')).toBeNull();
  });
});

describe('when QuickBooks refuses', () => {
  it('a refusal with nothing made removes the attempt and sends the row back with the reason; the others carry on', async () => {
    const w = new World();
    w.add('a');
    w.add('b');
    w.script.set('a', 'refuse');
    const run = await w.sender().post();
    expect(run).toMatchObject({ posted: 1, failed: 1 });
    expect(w.attempts.has('b1/a')).toBe(false);
    expect(w.result('a')).toEqual({ status: 'failed', message: expect.stringContaining('nothing was created') });
    expect((w.result('a')!['message'] as string)).toContain('Business Validation Error');
    expect(w.rows.get('b1/a')!.decision).toBe('pending');
    expect(w.result('b')).toMatchObject({ status: 'posted' });
  });

  it('a refusal that followed a try that did get through is not believed: the entry is found and recorded', async () => {
    const w = new World();
    w.add('a');
    w.script.set('a', 'refuse-after-making');
    const run = await w.sender().post();
    expect(run).toMatchObject({ posted: 1, failed: 0 });
    expect(w.result('a')).toMatchObject({ status: 'posted', qbo_id: w.made[0]!.Id });
    expect(w.made).toHaveLength(1);
  });

  it('a refusal while QuickBooks cannot be searched is kept as unclear, not failed', async () => {
    const w = new World();
    w.add('a');
    w.script.set('a', 'refuse');
    const sender = w.sender();
    const real = w.qbo.api;
    let writes = 0;
    w.qbo.api = async (m, p, params, body) => {
      if (m === 'POST' && p !== 'vendor') writes += 1;
      if (m === 'GET' && writes > 0 && /from (Purchase|Deposit|Transfer)/.test(params?.['query'] ?? '')) throw new Error('down');
      return real(m, p, params, body);
    };
    expect(await sender.post()).toMatchObject({ unclear: 1, failed: 0 });
    expect(w.attempts.get('b1/a')!.status).toBe('unclear');
  });

  it('a vendor QuickBooks already has (made since the list was read) is found, not a failure', async () => {
    const w = new World();
    w.vendorScript = 'duplicate';
    w.add('a', { description: 'RACE VENDOR' });
    expect(await w.sender().post()).toMatchObject({ posted: 1, failed: 0 });
    expect(w.made[0]).toBeDefined();
  });

  it('a lost authorization stops the run: the attempt is removed, the row is not failed, the rows not reached stay waiting', async () => {
    const w = new World();
    w.add('a');
    w.add('b');
    w.script.set('a', 'auth');
    const run = await w.sender().post();
    expect(run.stopped).toMatch(/press Connect again/);
    expect(run).toMatchObject({ posted: 0, failed: 0 });
    expect(w.attempts.size).toBe(0);
    expect(w.result('a')).toBeNull();
    expect(w.result('b')).toBeNull();
    expect(w.made).toEqual([]);
  });
});

describe('what is checked before anything is written', () => {
  it('finds an entry an earlier try made that was never recorded, and records it without writing again', async () => {
    const w = new World();
    w.add('r1');
    w.made.push({ entity: 'Purchase', Id: '700', TxnDate: '2026-11-02', PrivateNote: 'From bank download – Row r1', TotalAmt: 19, Amount: 19 });
    const run = await w.sender().post();
    expect(run).toMatchObject({ posted: 1 });
    expect(w.events.some(e => e.startsWith('write:'))).toBe(false);
    expect(w.result('r1')).toEqual({ status: 'posted', entity: 'Purchase', qbo_id: '700' });
  });

  it('knows its own row by the whole memo: "Row 12" is not "Row 123", but a note after the row is still the same row', async () => {
    const w = new World();
    w.add('12');
    w.made.push({ entity: 'Purchase', Id: '701', TxnDate: '2026-11-02', PrivateNote: 'From bank download – Row 123', TotalAmt: 19, Amount: 19 });
    await w.sender().post();
    expect(w.made.filter(m => m.PrivateNote === 'From bank download – Row 12')).toHaveLength(1);
    const w2 = new World();
    w2.add('9');
    w2.made.push({ entity: 'Purchase', Id: '702', TxnDate: '2026-11-02', PrivateNote: 'From bank download – Row 9 – sent unreconciled from Curia: x', TotalAmt: 19, Amount: 19 });
    await w2.sender().post();
    expect(w2.events.some(e => e.startsWith('write:'))).toBe(false);
  });

  it('writes nothing when QuickBooks cannot be searched, and stops the run', async () => {
    const w = new World();
    w.add('a');
    const sender = w.sender();
    const real = w.qbo.api;
    w.qbo.api = async (m, p, params, body) => {
      if (m === 'GET' && /from (Purchase|Deposit|Transfer)/.test(params?.['query'] ?? '')) throw new Error('connect ECONNREFUSED');
      return real(m, p, params, body);
    };
    const run = await sender.post();
    expect(run.stopped).toBe('QuickBooks could not be read just now: the rows left were not sent');
    expect(w.made).toEqual([]);
    expect(w.attempts.size).toBe(0);
    expect(JSON.stringify(run)).not.toContain('ECONNREFUSED');
  });

  it('will not start without usable rules or a connected QuickBooks', async () => {
    const w = new World();
    w.add('a');
    await expect(w.sender(null).post()).rejects.toThrow(/books rules are empty/);
    w.realm = 'AUTH';
    await expect(w.sender().post()).rejects.toThrow(SendError);
    expect(w.made).toEqual([]);
    expect(w.result('a')).toBeNull();
  });

  it('does not let two runs overlap', async () => {
    const w = new World();
    w.add('a');
    const sender = w.sender();
    const first = sender.post();
    await expect(sender.post()).rejects.toThrow(/already in progress/);
    await first;
  });

  it('brings a row up to date when its entry was recorded as made but the crash came before its result', async () => {
    const w = new World();
    w.add('a');
    w.attempts.set('b1/a', { batch_id: 'b1', row_id: 'a', request_id: 'a', entity: 'Purchase', status: 'posted', company_id: 'realm-1', qbo_id: '800', problem: null, attempted_at: new Date(w.now), payload: {} });
    await w.sender().post();
    expect(w.result('a')).toEqual({ status: 'posted', entity: 'Purchase', qbo_id: '800' });
    expect(w.made).toEqual([]);
  });

  it('leaves an attempt alone while Curia is connected to another QuickBooks company', async () => {
    const w = new World();
    w.add('r1');
    w.script.set('r1', 'timeout');
    await w.sender().post();
    w.realm = 'realm-2';
    await expect(w.sender().check('b1', 'r1')).rejects.toThrow(/another QuickBooks company/);
    w.now = new Date(w.now.getTime() + SETTLE_MS + 1000);
    await expect(w.sender().drop('b1', 'r1')).rejects.toThrow(/another QuickBooks company/);
    expect(w.attempts.has('b1/r1')).toBe(true);
  });

  it('has nothing to check for a row with no attempt, or one already posted', async () => {
    const w = new World();
    w.add('r1');
    await expect(w.sender().check('b1', 'r1')).rejects.toThrow(/nothing to check/);
    await w.sender().post();
    await expect(w.sender().check('b1', 'r1')).rejects.toThrow(/nothing to check/);
  });
});

describe('request ids', () => {
  it('are the row id when QuickBooks accepts it, and a stable hash of it when not', () => {
    expect(requestIdFor('abc123-0001')).toBe('abc123-0001');
    const odd = requestIdFor('row with spaces / and slashes');
    expect(odd).toMatch(/^r-[0-9a-f]{40}$/);
    expect(requestIdFor('row with spaces / and slashes')).toBe(odd);
    expect(requestIdFor('x'.repeat(80))).toMatch(/^r-/);
  });
});
