// skills/ventures/tools/ventures-todo-add/handler.ts — adds to-dos the principal asked for to one project (ADR-105).
//
// The manifest is `sensitivity: elevated`: the execution layer runs it only on a live message from the principal,
// including through delegate. A third party's email, a scheduled job and a woken task are all refused there.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';

export class VenturesTodoAddHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const assistant = ctx.venturesAssistant;
    if (!assistant) return { success: false, error: 'ventures-todo-add requires venturesAssistant capability' };
    try {
      return { success: true, data: await assistant.addTodos(String(ctx.input['businessId'] ?? ''), ctx.input['todos']) };
    } catch (err) {
      if (err instanceof VentureError) return { success: false, error: err.message };
      ctx.log.error({ err }, 'ventures-todo-add failed');
      return { success: false, error: 'The to-dos could not be added just now' };
    }
  }
}
