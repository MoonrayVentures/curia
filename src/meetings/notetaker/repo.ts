import type { DbPool } from '../../db/connection.js';

export type NotetakerStatus = 'pending' | 'scheduled' | 'done' | 'failed' | 'cancelled';

export interface NotetakerRow {
  id: string;
  account: string;
  eventId: string;
  title: string;
  meetingLink: string;
  startsAt: Date;
  endsAt: Date;
  notetakerId: string | null;
  status: NotetakerStatus;
  attempts: number;
}

interface DbRow {
  id: string;
  account: string;
  event_id: string;
  title: string;
  meeting_link: string;
  starts_at: Date;
  ends_at: Date;
  notetaker_id: string | null;
  status: NotetakerStatus;
  attempts: number;
}

const COLS = 'id, account, event_id, title, meeting_link, starts_at, ends_at, notetaker_id, status, attempts';

function mapRow(r: DbRow): NotetakerRow {
  return {
    id: r.id,
    account: r.account,
    eventId: r.event_id,
    title: r.title,
    meetingLink: r.meeting_link,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    notetakerId: r.notetaker_id,
    status: r.status,
    attempts: r.attempts,
  };
}

export interface MeetingInvite {
  account: string;
  eventId: string;
  title: string;
  meetingLink: string;
  startsAt: Date;
  endsAt: Date;
}

export class NotetakerRepo {
  constructor(private readonly pool: DbPool) {}

  /** Pending and scheduled meetings, oldest first. */
  async open(): Promise<NotetakerRow[]> {
    const { rows } = await this.pool.query<DbRow>(
      `SELECT ${COLS} FROM meeting_notetakers WHERE status IN ('pending', 'scheduled') ORDER BY starts_at`,
    );
    return rows.map(mapRow);
  }

  /**
   * Record an invitation. A new one, or one that was cancelled and is back, comes out 'pending';
   * any other existing row is returned unchanged apart from its title and end time.
   */
  async upsert(invite: MeetingInvite): Promise<NotetakerRow> {
    const { rows } = await this.pool.query<DbRow>(
      `INSERT INTO meeting_notetakers (account, event_id, title, meeting_link, starts_at, ends_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (account, event_id, starts_at) DO UPDATE SET
         title = EXCLUDED.title,
         ends_at = EXCLUDED.ends_at,
         meeting_link = CASE WHEN meeting_notetakers.status IN ('pending', 'cancelled')
                             THEN EXCLUDED.meeting_link ELSE meeting_notetakers.meeting_link END,
         status = CASE WHEN meeting_notetakers.status = 'cancelled' THEN 'pending' ELSE meeting_notetakers.status END,
         attempts = CASE WHEN meeting_notetakers.status = 'cancelled' THEN 0 ELSE meeting_notetakers.attempts END,
         updated_at = now()
       RETURNING ${COLS}`,
      [invite.account, invite.eventId, invite.title, invite.meetingLink, invite.startsAt, invite.endsAt],
    );
    return mapRow(rows[0]!);
  }

  async scheduled(id: string, notetakerId: string): Promise<void> {
    await this.pool.query(
      `UPDATE meeting_notetakers SET status = 'scheduled', notetaker_id = $2, attempts = 0, error = NULL, updated_at = now()
       WHERE id = $1`,
      [id, notetakerId],
    );
  }

  /** Count one failed try and keep the reason. Returns the new count. */
  async failedAttempt(id: string, error: string): Promise<number> {
    const { rows } = await this.pool.query<{ attempts: number }>(
      `UPDATE meeting_notetakers SET attempts = attempts + 1, error = $2, updated_at = now()
       WHERE id = $1 RETURNING attempts`,
      [id, error.slice(0, 500)],
    );
    return rows[0]!.attempts;
  }

  async finish(id: string, status: 'done' | 'failed' | 'cancelled', error?: string): Promise<void> {
    await this.pool.query(
      `UPDATE meeting_notetakers SET status = $2, error = $3, updated_at = now() WHERE id = $1`,
      [id, status, error?.slice(0, 500) ?? null],
    );
  }
}
