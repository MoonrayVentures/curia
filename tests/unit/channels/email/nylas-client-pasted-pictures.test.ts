// Inline parts are mostly logos; a larger inline picture is a screenshot the sender pasted, and is surfaced.
import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';

const { find } = vi.hoisted(() => ({ find: vi.fn() }));
vi.mock('nylas', () => ({ default: class { messages = { find }; } }));

import { NylasClient } from '../../../../src/channels/email/nylas-client.js';

const part = (filename: string, contentType: string, size: number, inline = true) =>
  ({ id: filename, filename, contentType, size, isInline: inline });

describe('pictures pasted into an email', () => {
  it('keeps real files and larger inline pictures, and drops logos and signature art', async () => {
    find.mockResolvedValue({ data: {
      id: 'm', threadId: 't', subject: 's', from: [{ email: 'a@example.com' }], to: [], cc: [], bcc: [], body: '', snippet: '',
      date: 1, unread: true, folders: ['INBOX'],
      attachments: [
        part('report.pdf', 'application/pdf', 900, false),
        part('screenshot.png', 'image/png', 250_000),
        part('photo.jpg', 'image/jpeg; name=photo.jpg', 40_000),
        part('logo.png', 'image/png', 4_000),
        part('signature.gif', 'image/gif', 250_000),
        part('invite.ics', 'text/calendar', 30_000),
      ],
    } });
    const message = await new NylasClient('k', 'g', pino({ level: 'silent' })).getMessage('m');
    expect(message.attachments.map(a => [a.filename, a.pasted ?? false])).toEqual([
      ['report.pdf', false], ['screenshot.png', true], ['photo.jpg', true],
    ]);
  });
});
