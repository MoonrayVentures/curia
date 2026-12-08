// To-dos added by the Project Manager against real Postgres (ADR-105): they land on the project's To-dos list as
// manual-only tasks, a retry adds nothing twice, and the Tasks API names the project. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import pino from 'pino';
import Fastify from 'fastify';
import { EventBus } from '../../src/bus/bus.js';
import type { Logger } from '../../src/logger.js';
import { TaskRepo } from '../../src/db/task-repo.js';
import { NodeStore } from '../../src/ventures/node-store.js';
import { TractionStore } from '../../src/ventures/traction-store.js';
import { addTodos } from '../../src/ventures/assistant/todo-adder.js';
import { taskRoutes, type TaskRouteOptions } from '../../src/channels/http/routes/tasks.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;

const PREFIX = 'TodoAdder Test';
const logger: Logger = pino({ level: 'silent' });

describeIf('adding to-dos to a project (ADR-105)', () => {
  let pool: pg.Pool;
  let repo: TaskRepo;
  let traction: TractionStore;
  let nodeId: string;

  const cleanup = async () => {
    await pool.query('DELETE FROM tasks WHERE title LIKE $1', [`${PREFIX}%`]);
    await pool.query('DELETE FROM venture_nodes WHERE name LIKE $1', [`${PREFIX}%`]);
  };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
  });
  beforeEach(async () => {
    await cleanup();
    repo = new TaskRepo(pool, new EventBus(logger), logger, 'UTC');
    traction = new TractionStore(pool, repo, 'UTC');
    nodeId = (await new NodeStore(pool).create({ name: `${PREFIX} project`, kind: 'personal' })).id;
  });
  afterAll(async () => { await cleanup(); await pool.end(); });

  it('adds manual-only to-dos, skips a title already open and reports a bad one', async () => {
    const first = await addTodos(traction, nodeId, [
      { title: `${PREFIX} call the bank`, dueOn: '2030-01-15' },
      { title: `${PREFIX} draft the memo`, owner: 'curia' },
      { title: `${PREFIX} bad day`, dueOn: 'next week' },
    ]);
    expect(first.added.map(t => [t.title, t.owner])).toEqual([[`${PREFIX} call the bank`, 'owner'], [`${PREFIX} draft the memo`, 'curia']]);
    expect(first.added[0]!.dueOn).toBe('2030-01-15');
    expect(first.added[1]!.dueOn).not.toBeNull();
    expect(first.refused).toHaveLength(1);

    const again = await addTodos(traction, nodeId, [{ title: `  ${PREFIX}  CALL THE BANK ` }]);
    expect(again.added).toEqual([]);
    expect(again.alreadyThere).toHaveLength(1);

    const { rows } = await pool.query<{ manual_only: boolean }>('SELECT manual_only FROM tasks WHERE title LIKE $1', [`${PREFIX}%`]);
    expect(rows.map(r => r.manual_only)).toEqual([true, true]);
  });

  it('refuses an unknown project and an empty list', async () => {
    await expect(addTodos(traction, '00000000-0000-0000-0000-000000000000', [{ title: `${PREFIX} x` }])).rejects.toThrow(/No such/i);
    await expect(addTodos(traction, nodeId, [])).rejects.toThrow(/At least one/);
  });

  it('names the project in the Tasks API, on the list and after a change', async () => {
    await addTodos(traction, nodeId, [{ title: `${PREFIX} listed` }]);
    await repo.createTask({ agentId: 'coordinator', title: `${PREFIX} loose`, owner: 'ceo', source: 'ceo' });
    const app = Fastify();
    await app.register(taskRoutes, {
      pool, logger, webAppBootstrapSecret: 'test-secret', sessions: new Map(), taskRepo: repo,
      contactService: {} as unknown as TaskRouteOptions['contactService'],
    });
    const headers = { 'x-web-bootstrap-secret': 'test-secret' };
    type Row = { id: string; title: string; projectId: string | null; projectName: string | null };
    const list = (await app.inject({ method: 'GET', url: '/api/tasks', headers })).json<{ tasks: Row[] }>().tasks;
    const listed = list.find(t => t.title === `${PREFIX} listed`)!;
    expect(listed).toMatchObject({ projectId: nodeId, projectName: `${PREFIX} project` });
    expect(list.find(t => t.title === `${PREFIX} loose`)).toMatchObject({ projectId: null, projectName: null });

    const patched = await app.inject({ method: 'PATCH', url: `/api/tasks/${listed.id}`, headers, payload: { priority: 70 } });
    expect(patched.json<{ task: Row }>().task.projectName).toBe(`${PREFIX} project`);
    await app.close();
  });
});
