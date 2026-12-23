// skills/books/tools/books-rules-read/handler.ts
//
// What the books specialist needs to propose changes to the books rules (ADR-109). Reads only.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';

export class BooksRulesReadHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const assistant = ctx.booksRuleAssistant;
    if (!assistant) return { success: false, error: 'books-rules-read requires booksRuleAssistant capability' };
    try {
      return { success: true, data: { ...(await assistant.read()) } };
    } catch (err) {
      ctx.log.error({ err }, 'books-rules-read failed');
      return { success: false, error: 'The books rules could not be read just now' };
    }
  }
}
