// repo.ts — to-do suggestions and the per-mailbox reading state (ADR-106, migration 171). All queries are parameterized.

import type { DbPool } from '../db/connection.js';

export interface SuggestionMailbox {
  id: string;
  name: string;
  address: string | null;
  ownerKind: 'principal' | 'agent';
  grantSecretKey: string;
  enabled: boolean;
  canRead: boolean;
  suggestTodos: boolean;
  readTo: Date | null;
  problem: string | null;
}

export type SuggestionStatus = 'pending' | 'added' | 'dismissed';

export interface Suggestion {
  number: number;
  mailbox: string | null;
  projectId: string | null;
  projectName: string | null;
  title: string;
  reason: string;
  dueOn: string | null;
  fromAddress: string;
  subject: string;
  receivedAt: Date;
  status: SuggestionStatus;
  announcedAt: Date | null;
}

export interface NewSuggestion {
  mailboxId: string;
  projectId: string | null;
  title: string;
  reason: string;
  dueOn: string | null;
  fromAddress: string;
  subject: string;
  receivedAt: Date;
}

interface DbMailbox {
  id: string; name: string; address: string | null; owner_kind: 'principal' | 'agent'; grant_secret_key: string;
  enabled: boolean; can_read: boolean; suggest_todos: boolean; suggest_todos_read_to: Date | null; suggest_todos_problem: string | null;
}

interface DbSuggestion {
  number: number; mailbox: string | null; project_id: string | null; project_name: string | null; title: string; reason: string;
  due_on: string | null; from_address: string; subject: string; received_at: Date; status: SuggestionStatus; announced_at: Date | null;
}

const MAILBOX_COLS =
  'id, name, address, owner_kind, grant_secret_key, enabled, can_read, suggest_todos, suggest_todos_read_to, suggest_todos_problem';
const SELECT = `
  SELECT s.number, COALESCE(m.address, m.name) AS mailbox, s.project_id, n.name AS project_name, s.title, s.reason,
         to_char(s.due_on, 'YYYY-MM-DD') AS due_on, s.from_address, s.subject, s.received_at, s.status, s.announced_at
    FROM todo_suggestions s
    LEFT JOIN mailboxes m ON m.id = s.mailbox_id
    LEFT JOIN venture_nodes n ON n.id = s.project_id`;

const mapMailbox = (r: DbMailbox): SuggestionMailbox => ({
  id: r.id, name: r.name, address: r.address, ownerKind: r.owner_kind, grantSecretKey: r.grant_secret_key, enabled: r.enabled,
  canRead: r.can_read, suggestTodos: r.suggest_todos, readTo: r.suggest_todos_read_to, problem: r.suggest_todos_problem,
});

const mapSuggestion = (r: DbSuggestion): Suggestion => ({
  number: r.number, mailbox: r.mailbox, projectId: r.project_id, projectName: r.project_name, title: r.title, reason: r.reason,
  dueOn: r.due_on, fromAddress: r.from_address, subject: r.subject, receivedAt: r.received_at, status: r.status,
  announcedAt: r.announced_at,
});

export class TodoSuggestionRepo {
  constructor(private readonly pool: DbPool) {}

  async mailboxes(): Promise<SuggestionMailbox[]> {
    const { rows } = await this.pool.query<DbMailbox>(`SELECT ${MAILBOX_COLS} FROM mailboxes ORDER BY name`);
    return rows.map(mapMailbox);
  }

  /** Turning it on starts from `now`: mail already there is never read. False when there is no such mailbox. */
  async setSuggestTodos(mailboxId: string, on: boolean, now: Date): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE mailboxes SET
         suggest_todos_read_to = CASE WHEN $2 AND NOT suggest_todos THEN $3 ELSE suggest_todos_read_to END,
         suggest_todos = $2, suggest_todos_problem = NULL, updated_at = now()
       WHERE id = $1`,
      [mailboxId, on, now],
    );
    return rowCount === 1;
  }

  async recordRead(mailboxId: string, readTo: Date, problem: string | null): Promise<void> {
    await this.pool.query(
      'UPDATE mailboxes SET suggest_todos_read_to = $2, suggest_todos_problem = $3 WHERE id = $1',
      [mailboxId, readTo, problem],
    );
  }

  async alreadyRead(mailboxId: string, messageIds: string[]): Promise<Set<string>> {
    const { rows } = await this.pool.query<{ message_id: string }>(
      'SELECT message_id FROM todo_suggestion_messages WHERE mailbox_id = $1 AND message_id = ANY($2::text[])',
      [mailboxId, messageIds],
    );
    return new Set(rows.map(r => r.message_id));
  }

  async readSince(mailboxId: string, since: Date): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM todo_suggestion_messages WHERE mailbox_id = $1 AND read_at >= $2',
      [mailboxId, since],
    );
    return rows[0]!.n;
  }

  /**
   * Mark a message read and save what came of it, together. A suggestion whose title is already waiting, or already an
   * open to-do on that project, is left out. Returns how many were saved.
   */
  async saveRead(mailboxId: string, messageId: string, suggestions: NewSuggestion[]): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const marked = await client.query(
        'INSERT INTO todo_suggestion_messages (mailbox_id, message_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [mailboxId, messageId],
      );
      let saved = 0;
      if (marked.rowCount === 1) {
        for (const s of suggestions) {
          const inserted = await client.query(
            `INSERT INTO todo_suggestions (mailbox_id, project_id, title, reason, due_on, from_address, subject, received_at)
             SELECT $1, $2::uuid, $3::text, $4, $5::date, $6, $7, $8
              WHERE NOT EXISTS (SELECT 1 FROM todo_suggestions WHERE status = 'pending' AND lower(title) = lower($3::text))
                AND NOT EXISTS (
                  SELECT 1 FROM venture_task_links l JOIN tasks t ON t.id = l.task_id
                   WHERE l.node_id = $2::uuid AND t.status NOT IN ('done', 'cancelled') AND lower(t.title) = lower($3::text))`,
            [s.mailboxId, s.projectId, s.title, s.reason, s.dueOn, s.fromAddress, s.subject, s.receivedAt],
          );
          saved += inserted.rowCount ?? 0;
        }
      }
      await client.query('COMMIT');
      return saved;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async pending(): Promise<Suggestion[]> {
    const { rows } = await this.pool.query<DbSuggestion>(`${SELECT} WHERE s.status = 'pending' ORDER BY s.number LIMIT 100`);
    return rows.map(mapSuggestion);
  }

  /**
   * Take a pending suggestion for deciding, so two answers cannot both act on it. Null when it is not pending.
   */
  async claim(number: number, status: Exclude<SuggestionStatus, 'pending'>): Promise<Suggestion | null> {
    const { rowCount } = await this.pool.query(
      `UPDATE todo_suggestions SET status = $2, decided_at = now() WHERE number = $1 AND status = 'pending'`,
      [number, status],
    );
    if (rowCount !== 1) return null;
    const { rows } = await this.pool.query<DbSuggestion>(`${SELECT} WHERE s.number = $1`, [number]);
    return rows[0] ? mapSuggestion(rows[0]) : null;
  }

  /** Put a claimed suggestion back, when adding it failed. */
  async release(number: number): Promise<void> {
    await this.pool.query(`UPDATE todo_suggestions SET status = 'pending', decided_at = NULL WHERE number = $1`, [number]);
  }

  async setTask(number: number, taskId: string): Promise<void> {
    await this.pool.query('UPDATE todo_suggestions SET task_id = $2 WHERE number = $1', [number, taskId]);
  }

  /** The newest time a summary listed anything, or null when none has gone out. */
  async lastAnnounced(): Promise<Date | null> {
    const { rows } = await this.pool.query<{ at: Date | null }>('SELECT max(announced_at) AS at FROM todo_suggestions');
    return rows[0]?.at ?? null;
  }

  async markAnnounced(numbers: number[], at: Date): Promise<void> {
    await this.pool.query('UPDATE todo_suggestions SET announced_at = $2 WHERE number = ANY($1::int[]) AND announced_at IS NULL', [numbers, at]);
  }
}
