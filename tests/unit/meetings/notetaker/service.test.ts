import { describe, expect, it, vi } from 'vitest';
import type { NylasCalendarEvent } from '../../../../src/channels/calendar/nylas-calendar-client.js';
import { hasMeetingInvitation } from '../../../../src/meetings/notetaker/invitation-note.js';
import { findMeetingLink } from '../../../../src/meetings/notetaker/meeting-link.js';
import { NylasNotetakerClient, parseTranscript } from '../../../../src/meetings/notetaker/nylas-notetaker-client.js';
import { invitesFrom } from '../../../../src/meetings/notetaker/service.js';

const NOW = new Date('2026-12-07T15:00:00Z');
const seconds = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
const MEET = 'https://meet.google.com/abc-defg-hij';

function event(over: Partial<NylasCalendarEvent> = {}): NylasCalendarEvent {
  return {
    id: 'ev1',
    title: 'Planning',
    description: '',
    location: '',
    startTime: seconds('2026-12-07T16:00:00Z'),
    endTime: seconds('2026-12-07T16:30:00Z'),
    startDate: null,
    endDate: null,
    participants: [{ email: 'Owner@example.com', name: '', status: 'yes' }],
    conferencing: { provider: 'Google Meet', details: { url: MEET } },
    status: 'confirmed',
    calendarId: 'primary',
    busy: true,
    metadata: null,
    ...over,
  };
}

const invites = (events: NylasCalendarEvent[]) => invitesFrom(events, 'ea', ['owner@example.com'], NOW);

describe('invitesFrom', () => {
  it('takes an upcoming call the principal is on', () => {
    expect(invites([event()])).toMatchObject([{ account: 'ea', eventId: 'ev1', meetingLink: MEET }]);
  });

  it('takes a call the principal organised', () => {
    expect(invites([event({ participants: [], organizerEmail: 'owner@example.com' })])).toHaveLength(1);
  });

  it('refuses a stranger’s invitation', () => {
    const stranger = event({ participants: [{ email: 'x@other.com', name: '', status: 'yes' }], organizerEmail: 'x@other.com' });
    expect(invites([stranger])).toEqual([]);
  });

  it('skips cancelled, finished, far-off, all-day and link-less events', () => {
    expect(
      invites([
        event({ status: 'cancelled' }),
        event({ startTime: seconds('2026-12-07T13:00:00Z'), endTime: seconds('2026-12-07T14:00:00Z') }),
        event({ startTime: seconds('2026-12-09T16:00:00Z'), endTime: seconds('2026-12-09T17:00:00Z') }),
        event({ startTime: null, endTime: null, startDate: '2026-12-07' }),
        event({ conferencing: null }),
      ]),
    ).toEqual([]);
  });
});

describe('findMeetingLink', () => {
  const bare = { conferencing: null, location: '', description: '' };

  it('finds Zoom and Teams links written into the invitation', () => {
    expect(findMeetingLink({ ...bare, location: 'https://us02web.zoom.us/j/123456?pwd=abc' })).toBe(
      'https://us02web.zoom.us/j/123456?pwd=abc',
    );
    expect(
      findMeetingLink({ ...bare, description: '<a href="https://teams.microsoft.com/l/meetup-join/19%3a?a=1&amp;b=2">Join</a>' }),
    ).toBe('https://teams.microsoft.com/l/meetup-join/19%3a?a=1&b=2');
  });

  it('ignores other hosts, including look-alikes', () => {
    expect(findMeetingLink({ ...bare, location: 'https://zoom.us.evil.example/j/1' })).toBeNull();
    expect(findMeetingLink({ ...bare, description: 'https://example.com/meet.google.com/abc-defg-hij' })).toBeNull();
  });
});

describe('hasMeetingInvitation', () => {
  const withType = (contentType: string) => ({ attachments: [{ isCalendarInvite: true, contentType }] });

  it('matches invitations, not replies or cancellations', () => {
    expect(hasMeetingInvitation(withType('text/calendar; method=REQUEST'))).toBe(true);
    expect(hasMeetingInvitation(withType('text/calendar; method=REPLY'))).toBe(false);
    expect(hasMeetingInvitation(withType('text/calendar; method=CANCEL'))).toBe(false);
    expect(hasMeetingInvitation({ attachments: [{ contentType: 'application/pdf' }] })).toBe(false);
    expect(hasMeetingInvitation(undefined)).toBe(false);
  });
});

describe('NylasNotetakerClient', () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it('books on the configured region and asks for notes', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json({ data: { id: 'nt1' } }, 201));
    const client = new NylasNotetakerClient('key', 'https://api.eu.nylas.com', fetchImpl);
    await expect(client.invite({ meetingLink: MEET, joinTime: 5, name: 'Seth', joinMessage: 'hi' })).resolves.toBe('nt1');
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://api.eu.nylas.com/v3/notetakers');
    expect(JSON.parse(String(init!.body))).toMatchObject({
      meeting_link: MEET,
      join_time: 5,
      notetaker_settings: { recording_type: 'audio', transcription: true, summary: true, action_items: true },
    });
  });

  it('reads the files without sending the API key to the file host', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/media')) {
        return json({ data: { summary: { url: 'https://files/s' }, action_items: { url: 'https://files/a' } } });
      }
      return url.endsWith('/s') ? json('We agreed.') : json(['Send the deck']);
    });
    const client = new NylasNotetakerClient('key', undefined, fetchImpl);
    await expect(client.notes('nt1')).resolves.toEqual({ summary: 'We agreed.', actionItems: ['Send the deck'], transcript: [] });
    for (const [url, init] of fetchImpl.mock.calls) {
      if (String(url).startsWith('https://files/')) expect(init?.headers).toBeUndefined();
    }
  });

  it('reports not-ready as null and ignores a repeat cancel', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => json({ error: { message: 'nope' } }, 404));
    const client = new NylasNotetakerClient('key', undefined, fetchImpl);
    await expect(client.notes('nt1')).resolves.toBeNull();
    await expect(client.cancel('nt1')).resolves.toBeUndefined();
  });

  it('reads both transcript shapes', () => {
    expect(parseTranscript(JSON.stringify({ type: 'speaker_labelled', transcript: [{ speaker: 'A', text: 'Hi' }] }))).toEqual([
      { speaker: 'A', text: 'Hi' },
    ]);
    expect(parseTranscript(JSON.stringify({ type: 'raw', transcript: 'Hi all' }))).toEqual([{ speaker: null, text: 'Hi all' }]);
  });
});
