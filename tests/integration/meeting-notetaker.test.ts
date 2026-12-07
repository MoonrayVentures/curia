import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import type { NylasCalendarEvent } from '../../src/channels/calendar/nylas-calendar-client.js';
import type { NotetakerClient } from '../../src/meetings/notetaker/nylas-notetaker-client.js';
import { NotetakerRepo } from '../../src/meetings/notetaker/repo.js';
import { MeetingNotetakerService } from '../../src/meetings/notetaker/service.js';
import { createSilentLogger } from '../../src/logger.js';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;

describeIf('MeetingNotetakerService', () => {
  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  afterAll(() => pool.end());
  beforeEach(async () => {
    await pool.query('DELETE FROM meeting_notetakers');
  });

  function setup() {
    let now = new Date('2026-12-07T15:00:00Z');
    let events: NylasCalendarEvent[] = [];
    let state = 'scheduled';
    let nextId = 0;
    const client = {
      invite: vi.fn<NotetakerClient['invite']>(async () => `nt${++nextId}`),
      cancel: vi.fn<NotetakerClient['cancel']>(async () => {}),
      state: vi.fn<NotetakerClient['state']>(async () => state),
      notes: vi.fn<NotetakerClient['notes']>(async () => ({
        summary: 'We agreed.',
        actionItems: ['Send the deck'],
        transcript: [{ speaker: 'Ana', text: 'Hello' }],
      })),
    };
    const documents = new Map<string, string>();
    const emailPrincipal = vi.fn(async (_account: string, _subject: string, _body: string) => true);
    const service = new MeetingNotetakerService({
      repo: new NotetakerRepo(pool),
      client,
      calendars: [{ account: 'ea', address: 'ea@example.com', listEvents: async () => events }],
      principalEmails: () => ['owner@example.com'],
      assistantName: () => 'Seth',
      timezone: () => 'America/Toronto',
      saveDocument: async (path, _type, _frontmatter, body) => void documents.set(path, body),
      emailPrincipal,
      logger: createSilentLogger(),
      now: () => now,
    });
    const meeting = (start: string, id = 'ev1'): NylasCalendarEvent => ({
      id,
      title: 'Planning',
      description: '',
      location: '',
      startTime: Date.parse(start) / 1000,
      endTime: Date.parse(start) / 1000 + 1800,
      startDate: null,
      endDate: null,
      participants: [{ email: 'owner@example.com', name: '', status: 'yes' }],
      conferencing: { details: { url: 'https://meet.google.com/abc-defg-hij' } },
      status: 'confirmed',
      calendarId: 'primary',
      busy: true,
      metadata: null,
    });
    return {
      service,
      client,
      documents,
      emailPrincipal,
      meeting,
      calendar: (...next: NylasCalendarEvent[]) => void (events = next),
      at: (iso: string) => void (now = new Date(iso)),
      state: (next: string) => void (state = next),
    };
  }

  it('books once, then emails the notes once', async () => {
    const t = setup();
    t.calendar(t.meeting('2026-12-07T16:00:00Z'));
    await t.service.tick();
    await t.service.tick();
    expect(t.client.invite).toHaveBeenCalledTimes(1);
    expect(t.client.invite.mock.calls[0]![0].joinTime).toBe(Date.parse('2026-12-07T16:00:00Z') / 1000);

    t.at('2026-12-07T16:40:00Z');
    t.calendar();
    t.state('media_processing');
    await t.service.tick();
    expect(t.emailPrincipal).not.toHaveBeenCalled();

    t.state('media_available');
    await t.service.tick();
    await t.service.tick();
    expect(t.emailPrincipal).toHaveBeenCalledTimes(1);
    expect(t.emailPrincipal.mock.calls[0]![2]).toContain('- Send the deck');
    expect([...t.documents.keys()].map((path) => path.split('/')[2]).sort()).toEqual(['minutes', 'transcripts']);
    expect(t.client.cancel).not.toHaveBeenCalled();
  });

  it('moves the booking with the meeting and drops it when the invitation goes', async () => {
    const t = setup();
    t.calendar(t.meeting('2026-12-07T16:00:00Z'));
    await t.service.tick();
    t.calendar(t.meeting('2026-12-07T18:00:00Z'));
    await t.service.tick();
    expect(t.client.cancel).toHaveBeenCalledWith('nt1');
    expect(t.client.invite).toHaveBeenCalledTimes(2);

    t.calendar();
    await t.service.tick();
    expect(t.client.cancel).toHaveBeenCalledWith('nt2');

    // Invited again: booked again.
    t.calendar(t.meeting('2026-12-07T18:00:00Z'));
    await t.service.tick();
    expect(t.client.invite).toHaveBeenCalledTimes(3);
  });

  it('joins at once when invited during the meeting', async () => {
    const t = setup();
    t.calendar(t.meeting('2026-12-07T14:50:00Z'));
    await t.service.tick();
    expect(t.client.invite.mock.calls[0]![0]).not.toHaveProperty('joinTime');
  });

  it('says so when nobody admits the notetaker', async () => {
    const t = setup();
    t.calendar(t.meeting('2026-12-07T16:00:00Z'));
    await t.service.tick();
    t.at('2026-12-07T16:15:00Z');
    t.state('failed_entry');
    await t.service.tick();
    await t.service.tick();
    expect(t.emailPrincipal).toHaveBeenCalledTimes(1);
    expect(t.emailPrincipal.mock.calls[0]![1]).toBe('No notes: Planning');
  });

  it('says so after repeated booking failures, then stops trying', async () => {
    const t = setup();
    t.client.invite.mockRejectedValue(new Error('billing'));
    t.calendar(t.meeting('2026-12-07T16:00:00Z'));
    for (let i = 0; i < 7; i++) await t.service.tick();
    expect(t.client.invite).toHaveBeenCalledTimes(5);
    expect(t.emailPrincipal).toHaveBeenCalledTimes(1);
  });
});
