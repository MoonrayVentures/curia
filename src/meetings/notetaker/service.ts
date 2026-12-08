// service.ts — meeting notes for calls the assistant is invited to (ADR-104).
//
// Every tick: read each assistant calendar, send a notetaker to the meetings the principal is on,
// withdraw it from meetings that moved or were dropped, and turn finished recordings into a saved
// transcript plus an email of the summary and action items to the principal.
//
// Only meetings with the principal on the invitation are joined. Anyone can send the assistant an
// invitation; without that rule a stranger could have it record their call at the owner's cost.

import { DateTime } from 'luxon';
import type { Logger } from '../../logger.js';
import type { NylasCalendarEvent } from '../../channels/calendar/nylas-calendar-client.js';
import { findMeetingLink } from './meeting-link.js';
import type { NotetakerClient, NotetakerNotes } from './nylas-notetaker-client.js';
import type { MeetingInvite, NotetakerRepo, NotetakerRow } from './repo.js';

const TICK_MS = 2 * 60_000;
const LOOK_BACK_MS = 12 * 3_600_000;
const LOOK_AHEAD_MS = 24 * 3_600_000;
const GIVE_UP_AFTER_END_MS = 12 * 3_600_000;
const CALENDAR_BACKOFF_MS = 15 * 60_000;
const MAX_ATTEMPTS = 5;
/** Notetaker states after which no recording will ever appear. */
const DEAD_STATES: Record<string, string> = {
  failed_entry: 'nobody let the notetaker into the call',
  no_media: 'nothing was recorded',
  media_error: 'the recording could not be processed',
  media_deleted: 'the recording was deleted before it could be read',
};

export interface AssistantCalendar {
  account: string;
  address: string;
  listEvents(timeMin: string, timeMax: string): Promise<NylasCalendarEvent[]>;
}

export interface NotetakerServiceDeps {
  repo: NotetakerRepo;
  client: NotetakerClient;
  calendars: AssistantCalendar[];
  /** The principal's verified email addresses, read each tick so edits apply at once. */
  principalEmails: () => string[];
  assistantName: () => string;
  timezone: () => string;
  saveDocument: (path: string, type: string, frontmatter: Record<string, unknown>, body: string) => Promise<void>;
  /** Email the principal from the given assistant mailbox. False when it did not go out. */
  emailPrincipal: (account: string, subject: string, body: string) => Promise<boolean>;
  logger: Logger;
  now?: () => Date;
}

/** The meetings on one calendar that should get a notetaker. */
export function invitesFrom(
  events: NylasCalendarEvent[],
  account: string,
  principalEmails: string[],
  now: Date,
): MeetingInvite[] {
  const principal = new Set(principalEmails.map((email) => email.toLowerCase()));
  const invites: MeetingInvite[] = [];
  for (const event of events) {
    if (event.status === 'cancelled' || event.startTime === null || event.endTime === null) continue;
    const startsAt = new Date(event.startTime * 1000);
    const endsAt = new Date(event.endTime * 1000);
    if (endsAt <= now || startsAt.getTime() > now.getTime() + LOOK_AHEAD_MS) continue;
    const people = [...event.participants.map((p) => p.email), event.organizerEmail ?? ''];
    if (!people.some((email) => principal.has(email.toLowerCase()))) continue;
    const meetingLink = findMeetingLink(event);
    if (!meetingLink) continue;
    invites.push({ account, eventId: event.id, title: event.title.trim() || 'Untitled meeting', meetingLink, startsAt, endsAt });
  }
  return invites;
}

export function notesEmail(row: NotetakerRow, notes: NotetakerNotes, when: string, transcriptPath: string | null): string {
  const parts = [`Notes from **${row.title}**, ${when}.`, '## Summary', notes.summary || 'No summary was produced.'];
  parts.push(
    '## Action items',
    notes.actionItems.length > 0 ? notes.actionItems.map((item) => `- ${item}`).join('\n') : 'None picked up.',
  );
  if (transcriptPath) parts.push(`I saved the full transcript at \`${transcriptPath}\`. Reply if you want something from it.`);
  parts.push('These notes are machine-made, so check names and figures before relying on them.');
  return parts.join('\n\n');
}

export class MeetingNotetakerService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly calendarRetryAt = new Map<string, number>();
  private readonly calendarWarned = new Set<string>();

  constructor(private readonly deps: NotetakerServiceDeps) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Never rejects. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const calendar of this.deps.calendars) await this.schedule(calendar);
      await this.collect();
    } catch (err) {
      this.deps.logger.error({ err }, 'meeting notetaker: tick failed');
    } finally {
      this.running = false;
    }
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private async schedule(calendar: AssistantCalendar): Promise<void> {
    const now = this.now();
    if ((this.calendarRetryAt.get(calendar.account) ?? 0) > now.getTime()) return;
    const principal = this.deps.principalEmails();
    // A mailbox that is the principal's own is not the assistant being invited.
    if (principal.length === 0 || principal.some((email) => email.toLowerCase() === calendar.address.toLowerCase())) return;

    let events: NylasCalendarEvent[];
    try {
      events = await calendar.listEvents(
        new Date(now.getTime() - LOOK_BACK_MS).toISOString(),
        new Date(now.getTime() + LOOK_AHEAD_MS).toISOString(),
      );
    } catch (err) {
      // A failed read says nothing about the meetings, so nothing is cancelled.
      this.calendarRetryAt.set(calendar.account, now.getTime() + CALENDAR_BACKOFF_MS);
      this.deps.logger.warn({ err, account: calendar.account }, 'meeting notetaker: could not read the calendar');
      await this.warnNoCalendarAccess(calendar, err);
      return;
    }
    this.calendarRetryAt.delete(calendar.account);

    const invites = invitesFrom(events, calendar.account, principal, now);
    const wanted = new Set(invites.map((invite) => `${invite.eventId}@${invite.startsAt.getTime()}`));
    const open = await this.deps.repo.open();

    // Withdraw first, so a moved meeting never has two bots booked.
    for (const row of open) {
      if (row.account !== calendar.account || row.startsAt <= now) continue;
      if (wanted.has(`${row.eventId}@${row.startsAt.getTime()}`)) continue;
      await this.withdraw(row);
    }

    for (const invite of invites) {
      const current = open.find(
        (row) => row.account === invite.account && row.eventId === invite.eventId && row.startsAt.getTime() === invite.startsAt.getTime(),
      );
      // The call link changed before the meeting started: book again with the new one.
      if (current?.status === 'scheduled' && current.meetingLink !== invite.meetingLink && current.startsAt > now) {
        if (!(await this.withdraw(current))) continue;
      }
      // Two assistant mailboxes on one invitation still get one bot.
      const twin = open.some(
        (row) =>
          row.account !== invite.account && row.status === 'scheduled' &&
          row.meetingLink === invite.meetingLink && row.startsAt.getTime() === invite.startsAt.getTime(),
      );
      if (twin) continue;
      const row = await this.deps.repo.upsert(invite);
      if (row.status === 'pending') await this.book(row);
    }
  }

  private async withdraw(row: NotetakerRow): Promise<boolean> {
    try {
      if (row.notetakerId) await this.deps.client.cancel(row.notetakerId);
      await this.deps.repo.finish(row.id, 'cancelled');
      this.deps.logger.info({ meetingId: row.id }, 'meeting notetaker: withdrawn');
      return true;
    } catch (err) {
      this.deps.logger.warn({ err, meetingId: row.id }, 'meeting notetaker: could not cancel, will retry');
      return false;
    }
  }

  private async book(row: NotetakerRow): Promise<void> {
    const name = this.deps.assistantName();
    const startsSoon = row.startsAt.getTime() <= this.now().getTime() + 60_000;
    try {
      const notetakerId = await this.deps.client.invite({
        meetingLink: row.meetingLink,
        ...(startsSoon ? {} : { joinTime: Math.floor(row.startsAt.getTime() / 1000) }),
        name: `${name} (notetaker)`,
        joinMessage: `Hi, this is ${name}'s notetaker. I'm recording this meeting to take notes. The host can remove me at any time.`,
      });
      await this.deps.repo.scheduled(row.id, notetakerId);
      this.deps.logger.info({ meetingId: row.id, startsAt: row.startsAt.toISOString() }, 'meeting notetaker: booked');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const attempts = await this.deps.repo.failedAttempt(row.id, message);
      this.deps.logger.warn({ err, meetingId: row.id, attempts }, 'meeting notetaker: could not book');
      if (attempts >= MAX_ATTEMPTS) await this.giveUp(row, `the notetaker could not be booked: ${message}`);
    }
  }

  private async collect(): Promise<void> {
    const now = this.now();
    for (const row of await this.deps.repo.open()) {
      if (row.startsAt > now) continue;
      try {
        await this.collectOne(row, now);
      } catch (err) {
        this.deps.logger.warn({ err, meetingId: row.id }, 'meeting notetaker: could not collect the notes, will retry');
        if (now.getTime() > row.endsAt.getTime() + GIVE_UP_AFTER_END_MS) {
          await this.giveUp(row, err instanceof Error ? err.message : String(err));
        }
      }
    }
  }

  private async collectOne(row: NotetakerRow, now: Date): Promise<void> {
    const overdue = now.getTime() > row.endsAt.getTime() + GIVE_UP_AFTER_END_MS;
    if (!row.notetakerId) {
      if (row.endsAt <= now) await this.giveUp(row, 'the notetaker was never booked');
      return;
    }
    const state = await this.deps.client.state(row.notetakerId);
    const dead = DEAD_STATES[state];
    if (dead) {
      await this.giveUp(row, dead);
      return;
    }
    const notes = state === 'media_available' ? await this.deps.client.notes(row.notetakerId) : null;
    if (!notes) {
      if (overdue) await this.giveUp(row, 'no recording arrived');
      return;
    }
    await this.deliver(row, notes);
  }

  private async deliver(row: NotetakerRow, notes: NotetakerNotes): Promise<void> {
    const start = DateTime.fromJSDate(row.startsAt).setZone(this.deps.timezone());
    const date = start.toISODate() ?? row.startsAt.toISOString().slice(0, 10);
    const when = start.toFormat("ccc d LLL, h:mm a ZZZZ");
    const frontmatter = { meeting_title: row.title, started_at: row.startsAt.toISOString(), sensitivity: 'internal' };

    let transcriptPath: string | null = null;
    if (notes.transcript.length > 0) {
      transcriptPath = `/meetings/transcripts/${date}-${row.id}.md`;
      const body = notes.transcript.map((line) => (line.speaker ? `**${line.speaker}:** ${line.text}` : line.text)).join('\n\n');
      await this.deps.saveDocument(transcriptPath, 'meeting-transcript', frontmatter, `# ${row.title}\n\n${body}`);
    }
    const email = notesEmail(row, notes, when, transcriptPath);
    await this.deps.saveDocument(`/meetings/minutes/${date}-${row.id}.md`, 'meeting-minutes', frontmatter, email);

    const sent = await this.deps.emailPrincipal(row.account, `Notes: ${row.title}`, email);
    if (sent) {
      await this.deps.repo.finish(row.id, 'done');
      return;
    }
    if ((await this.deps.repo.failedAttempt(row.id, 'the notes email was not sent')) >= MAX_ATTEMPTS) {
      // The summary itself may be what the outbound checks reject, so send only where to find it.
      await this.giveUp(row, `the notes email was blocked; they are saved at /meetings/minutes/${date}-${row.id}.md`);
    }
  }

  /** Close the meeting and say why, so a missing set of notes is never silent. */
  private async giveUp(row: NotetakerRow, reason: string): Promise<void> {
    await this.deps.repo.finish(row.id, 'failed', reason);
    this.deps.logger.warn({ meetingId: row.id, reason }, 'meeting notetaker: no notes for this meeting');
    await this.deps.emailPrincipal(
      row.account,
      `No notes: ${row.title}`,
      `I could not take notes for **${row.title}**: ${reason}.`,
    );
  }

  private async warnNoCalendarAccess(calendar: AssistantCalendar, err: unknown): Promise<void> {
    const status = (err as { statusCode?: number } | null)?.statusCode;
    if (status !== 403 || this.calendarWarned.has(calendar.account)) return;
    this.calendarWarned.add(calendar.account);
    await this.deps.emailPrincipal(
      calendar.account,
      'I cannot see my calendar, so I cannot take meeting notes',
      `Meeting invitations sent to ${calendar.address} are not being picked up: the mailbox connection has no calendar access. ` +
        'In Nylas, re-authenticate that grant with the calendar permission included.',
    );
  }
}
