// A message in the assistant's inbox is marked read once its turn is over, so unread there means not yet
// dealt with. It stays unread when the turn failed or the reply did not go out, and in the principal's
// own mailbox unread is never touched.
import { describe, it, expect, vi } from 'vitest';
import { EmailAdapter } from '../../../../src/channels/email/email-adapter.js';
import { createSilentLogger } from '../../../../src/logger.js';
import { createOutboundMessage, type BusEvent } from '../../../../src/bus/events.js';
import type { OutboundGateway } from '../../../../src/skills/outbound-gateway.js';
import type { ContactService } from '../../../../src/contacts/contact-service.js';
import type { EventBus } from '../../../../src/bus/bus.js';
import type { NylasMessage } from '../../../../src/channels/email/nylas-client.js';

const message: NylasMessage = {
  id: 'msg-1', threadId: 'thread-abc', subject: 'Hello', from: [{ email: 'ceo@example.com' }],
  to: [{ email: 'ea@example.com' }], cc: [], bcc: [], body: '<p>Hi</p>', snippet: 'Hi', date: 1700000000,
  unread: true, folders: ['INBOX'], attachments: [],
};

/** Runs one poll and its turn. `reply` makes the turn answer, with that gateway result. */
async function handle(options: { principalMailbox?: boolean; turnFails?: boolean; reply?: object } = {}) {
  let outbound: ((event: BusEvent) => Promise<void>) | undefined;
  const gateway = {
    listEmailMessages: vi.fn().mockResolvedValue([message]),
    send: vi.fn().mockResolvedValue(options.reply ?? { success: true, messageId: 'sent-1' }),
    createEmailDraft: vi.fn().mockResolvedValue({ success: true, draftId: 'draft-1' }),
    linkGatedAction: vi.fn().mockResolvedValue(undefined),
    isPrincipalMailbox: vi.fn().mockReturnValue(options.principalMailbox ?? false),
    markEmailAsRead: vi.fn().mockResolvedValue({ success: true }),
  };
  let turnDone = false;
  const turn = async (_layer: string, event: BusEvent) => {
    if (event.type !== 'inbound.message') return;
    try {
      if (options.turnFails) throw new Error('turn failed');
      if (options.reply) {
        await outbound!(createOutboundMessage({ conversationId: 'email:thread-abc', channelId: 'email', content: 'Hello back.', parentEventId: 't1' }));
      }
    } finally {
      turnDone = true;
    }
  };
  const bus = {
    subscribe: vi.fn((type: string, _layer: string, handler: (event: BusEvent) => Promise<void>) => { if (type === 'outbound.message') outbound = handler; }),
    publish: vi.fn(turn),
    stagePublish: vi.fn(async (layer: string, event: BusEvent) => ({ deliver: () => turn(layer, event) })),
    deliverPersisted: vi.fn(),
  } as unknown as EventBus;
  const adapter = new EmailAdapter({
    accountId: 'curia', bus, logger: createSilentLogger(), outboundGateway: gateway as unknown as OutboundGateway,
    contactService: { resolveByChannelIdentity: vi.fn().mockResolvedValue({ id: 'existing' }) } as unknown as ContactService,
    pollingIntervalMs: 7_200_000, selfEmail: 'ea@example.com', suppressedSenderEmails: [], contactCreationMaxPerMessage: 10,
    contactCreationMaxPerHour: 100, maxConcurrentTurns: 4, ceoEmail: 'ceo@example.com', timezone: 'America/Toronto',
  });
  await adapter.start(); // subscribes for replies and runs the first poll
  await vi.waitFor(() => expect(turnDone).toBe(true));
  await new Promise(resolve => setTimeout(resolve, 10)); // the mark follows the turn
  await adapter.stop();
  return gateway;
}

describe('marking handled mail read', () => {
  it('marks a message read after a turn with no reply, or a reply that was sent', async () => {
    expect((await handle()).markEmailAsRead).toHaveBeenCalledWith('msg-1', 'curia');
    expect((await handle({ reply: { success: true, messageId: 'sent-1' } })).markEmailAsRead).toHaveBeenCalledWith('msg-1', 'curia');
  });

  it('leaves it unread when the turn failed or the reply was held', async () => {
    expect((await handle({ turnFails: true })).markEmailAsRead).not.toHaveBeenCalled();
    const held = await handle({ reply: { success: false, gated: true, blockedReason: 'needs approval' } });
    expect(held.send).toHaveBeenCalled();
    expect(held.markEmailAsRead).not.toHaveBeenCalled();
  });

  it('never touches the principal’s own mailbox', async () => {
    expect((await handle({ principalMailbox: true })).markEmailAsRead).not.toHaveBeenCalled();
  });
});
