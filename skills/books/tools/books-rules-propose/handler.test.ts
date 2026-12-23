import { describe, it, expect, vi } from 'vitest';
import { BooksRulesProposeHandler } from './handler.js';
import { BooksProposalError } from '../../../../src/books/rules/books-rule-proposals.js';
import type { ToolContext } from '../../../../src/skills/types.js';
import { createSilentLogger } from '../../../../src/logger.js';

const origin = (channelId: string) => ({ delegationOrigin: { conversationId: 'chat-1', channelId, agentId: 'coordinator' } });
const proposal = { id: 'p', changes: [{ op: 'add' }, { op: 'add' }, { op: 'remove' }, { op: 'set' }] };
const run = async (over: Partial<ToolContext>, propose = vi.fn().mockResolvedValue(proposal)) => {
  const ctx = { input: { changes: [{ op: 'add' }], conversationId: 'chat-9' }, log: createSilentLogger(), channelId: 'internal', taskMetadata: origin('web'), booksRuleAssistant: { propose }, ...over } as unknown as ToolContext;
  return { result: await new BooksRulesProposeHandler().execute(ctx), propose };
};

describe('books-rules-propose', () => {
  it('fails closed without the booksRuleAssistant capability', async () => {
    expect((await run({ booksRuleAssistant: undefined })).result).toEqual({ success: false, error: expect.stringContaining('booksRuleAssistant') });
  });
  it('proposes into the chat the delegation came from, not one the model names, and says nothing has changed', async () => {
    const { result, propose } = await run({});
    expect(propose).toHaveBeenCalledWith('chat-1', [{ op: 'add' }]);
    expect(result).toMatchObject({ success: true, data: { proposed: true, status: expect.stringContaining('NOTHING HAS CHANGED YET'), toSet: 1, toAdd: 2, toRemove: 1 } });
  });
  it('refuses anything but a delegated request from the web chat', async () => {
    for (const over of [{ taskMetadata: origin('signal') }, { taskMetadata: origin('email') }, { taskMetadata: undefined }, { channelId: 'scheduler' }, { channelId: 'web' }]) {
      const { result, propose } = await run(over);
      expect(result.success).toBe(false);
      expect(propose).not.toHaveBeenCalled();
    }
  });
  it('passes on a plain refusal but not the cause of a failure', async () => {
    expect((await run({}, vi.fn().mockRejectedValue(new BooksProposalError('Give at least one change')))).result).toEqual({ success: false, error: 'Give at least one change' });
    expect(JSON.stringify((await run({}, vi.fn().mockRejectedValue(new Error('password=hunter2')))).result)).not.toContain('hunter2');
  });
});
