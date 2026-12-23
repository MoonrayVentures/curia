// skills/books/tools/books-rules-propose/handler.ts
//
// Puts proposed changes to the books rules in front of the owner, in the web chat they asked from (ADR-109). It writes a
// proposal and nothing else: only the owner's console can apply one. The chat is taken from the delegation record that
// only `delegate` writes, never from the model's input.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';
import { delegationOriginChannelId, delegationOriginConversationId } from '../../../../src/agents/delegated-task-context.js';
import { BooksProposalError } from '../../../../src/books/rules/books-rule-proposals.js';

export const AWAITING = 'NOTHING HAS CHANGED YET. A card in the chat shows these changes to the books rules. They are saved only if the owner replies "yes" or presses Apply there.';

export class BooksRulesProposeHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const assistant = ctx.booksRuleAssistant;
    if (!assistant) return { success: false, error: 'books-rules-propose requires booksRuleAssistant capability' };
    const conversationId = delegationOriginConversationId(ctx.taskMetadata);
    if (ctx.channelId !== 'internal' || !conversationId || delegationOriginChannelId(ctx.taskMetadata) !== 'web') {
      return { success: false, error: 'Rule changes can only be proposed when the owner asks from the web chat' };
    }
    try {
      const proposal = await assistant.propose(conversationId, ctx.input['changes']);
      const count = (op: string) => proposal.changes.filter(c => c.op === op).length;
      return { success: true, data: { proposed: true, status: AWAITING, toSet: count('set'), toAdd: count('add'), toRemove: count('remove') } };
    } catch (err) {
      if (err instanceof BooksProposalError) return { success: false, error: err.message };
      ctx.log.error({ err }, 'books-rules-propose failed');
      return { success: false, error: 'The proposal could not be saved just now' };
    }
  }
}
