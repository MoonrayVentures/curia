// To-do suggestions against real Postgres (ADR-106): mail is read only for a mailbox switched on, suggestions wait,
// the summary goes out once a day, and only a yes adds anything. Mail and the model are stand-ins. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import pg from 'pg';
import pino from 'pino';
import Fastify from 'fastify';
import { EventBus } from '../../src/bus/bus.js';
import type { Logger } from '../../src/logger.js';
import { TaskRepo } from '../../src/db/task-repo.js';
import { NodeStore } from '../../src/ventures/node-store.js';
import { TractionStore } from '../../src/ventures/traction-store.js';
import { MailboxesRepo } from '../../src/mailboxes/mailboxes-repo.js';
import { TodoSuggestionRepo } from '../../src/todo-suggestions/repo.js';
import { SuggestionDecider } from '../../src/todo-suggestions/decide.js';
import { TodoSuggestionService, type SuggestionServiceDeps } from '../../src/todo-suggestions/service.js';
import { mailboxProject } from '../../src/todo-suggestions/start.js';
import { MailReadError, type IncomingMail } from '../../src/todo-suggestions/mail-reader.js';
import { ventureSuggestionRoutes } from '../../src/channels/http/routes/ventures-suggestions.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;

const PREFIX = 'Suggest Test';
const logger: Logger = pino({ level: 'silent' });
const START = new Date('2030-03-04T07:00:00Z');
const at = (minutes: number) => new Date(START.getTime() + minutes * 60_000);

const mail = (id: string, minutes: number, extra: Partial<IncomingMail> = {}): IncomingMail => ({
  id, fromAddress: 'vendor@example.com', fromName: 'Vendor', subject: `${PREFIX} contract`, text: 'Please sign it.',
  receivedAt: at(minutes), headers: [], ...extra,
});

describeIf('to-do suggestions (ADR-106)', () => {
  let pool: pg.Pool;
  let repo: TodoSuggestionRepo;
  let mailboxes: MailboxesRepo;
  let traction: TractionStore;
  let tasks: TaskRepo;
  let decider: SuggestionDecider;
  let nodeId: string;
  let mailboxId: string;
  let now: Date;
  let inbox: IncomingMail[];
  let answer: string;
  const extract = vi.fn(async () => ({ ok: true as const, text: answer }));
  const emailPrincipal = vi.fn(async (_subject: string, _body: string) => true);

  const cleanup = async () => {
    await pool.query('DELETE FROM todo_suggestions');
    await pool.query('DELETE FROM mailboxes WHERE name LIKE $1', ['suggest-test%']);
    await pool.query('DELETE FROM tasks WHERE title LIKE $1', [`${PREFIX}%`]);
    await pool.query('DELETE FROM venture_nodes WHERE name LIKE $1', [`${PREFIX}%`]);
  };
  const service = (extra: Partial<SuggestionServiceDeps> = {}) => new TodoSuggestionService({
    repo,
    reader: { since: async (_access, after) => inbox.filter(m => m.receivedAt > after) },
    llm: { extract },
    access: async () => ({ apiKey: 'k', apiUri: 'https://api.eu.nylas.com', grantId: 'g' }),
    projects: async () => [{ id: nodeId, name: `${PREFIX} project` }],
    mailboxProject: mailboxProject(mailboxes),
    ownAddresses: () => ['Owner@Example.com'],
    timezone: () => 'UTC',
    emailPrincipal,
    summaryHour: 8,
    intervalMs: 60_000,
    logger,
    now: () => now,
    ...extra,
  });

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
  });
  beforeEach(async () => {
    await cleanup();
    extract.mockClear();
    emailPrincipal.mockClear();
    repo = new TodoSuggestionRepo(pool);
    mailboxes = new MailboxesRepo(pool);
    tasks = new TaskRepo(pool, new EventBus(logger), logger, 'UTC');
    traction = new TractionStore(pool, tasks, 'UTC');
    decider = new SuggestionDecider({ repo, traction, tasks });
    nodeId = (await new NodeStore(pool).create({ name: `${PREFIX} project`, kind: 'personal' })).id;
    mailboxId = (await mailboxes.create({ name: 'suggest-test', ownerKind: 'agent', grantSecretKey: 'suggest_test_grant' })).id;
    now = at(30);
    inbox = [mail('m1', 10)];
    answer = JSON.stringify([{ title: `${PREFIX} sign the contract`, reason: 'They ask for a signature.', dueOn: '2030-03-08', project: 1 }]);
  });
  afterAll(async () => { await cleanup(); await pool.end(); });

  it('reads nothing until the mailbox is switched on, then only mail from after that', async () => {
    await service().tick();
    expect(extract).not.toHaveBeenCalled();

    await repo.setSuggestTodos(mailboxId, true, START);
    inbox = [mail('old', -60), mail('m1', 10)];
    await service().tick();
    expect(extract).toHaveBeenCalledTimes(1);
    expect(await repo.pending()).toMatchObject([
      { title: `${PREFIX} sign the contract`, projectId: nodeId, dueOn: '2030-03-08', fromAddress: 'vendor@example.com' },
    ]);
    // Nothing was added.
    expect(await traction.todos(nodeId)).toEqual([]);
    // The same email is not paid for twice.
    await service().tick();
    expect(extract).toHaveBeenCalledTimes(1);
  });

  it('skips the owner\'s own mail and bulk mail without asking the model', async () => {
    await repo.setSuggestTodos(mailboxId, true, START);
    inbox = [
      mail('mine', 10, { fromAddress: 'owner@example.com' }),
      mail('list', 11, { headers: [{ name: 'List-Unsubscribe', value: '<mailto:x@example.com>' }] }),
      mail('auto', 12, { headers: [{ name: 'Auto-Submitted', value: 'auto-replied' }] }),
    ];
    await service().tick();
    expect(extract).not.toHaveBeenCalled();
  });

  it('leaves an email for later when the model call fails, and says why a mailbox cannot be read', async () => {
    await repo.setSuggestTodos(mailboxId, true, START);
    await service({ llm: { extract: async () => ({ ok: false, error: 'down' }) } }).tick();
    expect(await repo.pending()).toEqual([]);
    await service().tick();
    expect(await repo.pending()).toHaveLength(1);

    await service({ reader: { since: async () => { throw new MailReadError(403); } } }).tick();
    expect((await repo.mailboxes()).find(m => m.id === mailboxId)?.problem).toMatch(/refused access/);
  });

  it('sends one summary a day, after the hour', async () => {
    await repo.setSuggestTodos(mailboxId, true, START);
    now = at(30); // 07:30
    await service().tick();
    expect(emailPrincipal).not.toHaveBeenCalled();
    now = at(90); // 08:30
    await service().tick();
    await service().tick();
    expect(emailPrincipal).toHaveBeenCalledTimes(1);
    const [subject, body] = emailPrincipal.mock.calls[0]!;
    expect(subject).toBe('To-do suggestions: 1 waiting');
    expect(body).toContain(`${PREFIX} sign the contract`);
    expect(body).toContain('Nothing has been added yet');

    // A new one the same day waits for tomorrow.
    inbox.push(mail('m2', 95));
    answer = JSON.stringify([{ title: `${PREFIX} pay the invoice` }]);
    now = at(120);
    await service().tick();
    expect(emailPrincipal).toHaveBeenCalledTimes(1);
    now = at(24 * 60 + 90);
    await service().tick();
    expect(emailPrincipal).toHaveBeenCalledTimes(2);
  });

  it('adds only on a yes, to a project or as a plain task, and only once', async () => {
    await repo.setSuggestTodos(mailboxId, true, START);
    answer = JSON.stringify([
      { title: `${PREFIX} sign the contract`, project: 1 },
      { title: `${PREFIX} call them back` },
      { title: `${PREFIX} not worth it` },
    ]);
    await service().tick();
    const [first, second, third] = await repo.pending();
    // The mailbox serves no project, so only the one the model named has one.
    expect([first!.projectId, second!.projectId]).toEqual([nodeId, null]);

    const done = await decider.decide([{ number: first!.number }, { number: second!.number }], [third!.number]);
    expect(done.refused).toEqual([]);
    expect((await traction.todos(nodeId)).map(t => t.title)).toEqual([`${PREFIX} sign the contract`]);
    const { rows } = await pool.query('SELECT owner, manual_only FROM tasks WHERE title = $1', [`${PREFIX} call them back`]);
    expect(rows).toEqual([{ owner: 'ceo', manual_only: false }]);
    expect(await repo.pending()).toEqual([]);
    expect((await decider.decide([{ number: first!.number }], [])).refused).toHaveLength(1);
  });

  it('keeps a suggestion waiting when adding it is refused', async () => {
    await repo.setSuggestTodos(mailboxId, true, START);
    await service().tick();
    const [waiting] = await repo.pending();
    const done = await decider.decide([{ number: waiting!.number, dueOn: 'friday' }], []);
    expect(done.refused).toHaveLength(1);
    expect(await repo.pending()).toHaveLength(1);
  });

  it('serves the console page to the signed-in owner only, without the grant', async () => {
    const app = Fastify();
    await app.register(ventureSuggestionRoutes, { logger, repo, decider, webAppBootstrapSecret: 'test-secret', sessions: new Map() });
    expect((await app.inject({ method: 'GET', url: '/api/ventures/suggestions' })).statusCode).toBe(401);
    const headers = { 'x-web-bootstrap-secret': 'test-secret' };
    const switched = await app.inject({ method: 'PATCH', url: `/api/ventures/suggestions/mailboxes/${mailboxId}`, headers, payload: { suggestTodos: true } });
    expect(switched.statusCode).toBe(200);
    // Turned on through the route, so mail is read from the real now.
    inbox = [mail('m1', 0, { receivedAt: new Date(Date.now() + 5_000) })];
    now = new Date(Date.now() + 10_000);
    await service().tick();
    const got = await app.inject({ method: 'GET', url: '/api/ventures/suggestions', headers });
    expect(got.body).not.toContain('suggest_test_grant');
    const { suggestions } = got.json<{ suggestions: Array<{ number: number }> }>();
    expect(suggestions).toHaveLength(1);
    const url = `/api/ventures/suggestions/${suggestions[0]!.number}/add`;
    expect((await app.inject({ method: 'POST', url, headers, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url, headers, payload: { projectId: nodeId } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url, headers, payload: { projectId: nodeId } })).statusCode).toBe(409);
    await app.close();
  });
});
