// skills/ventures/tools/ventures-suggestions/handler.ts — the to-do suggestions waiting for the owner (ADR-106). Read-only.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';

export class VenturesSuggestionsHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const assistant = ctx.venturesAssistant;
    if (!assistant) return { success: false, error: 'ventures-suggestions requires venturesAssistant capability' };
    try {
      const waiting = await assistant.suggestions();
      return {
        success: true,
        data: {
          suggestions: waiting.map(s => ({
            number: s.number, title: s.title, reason: s.reason, project: s.projectName, projectId: s.projectId, dueOn: s.dueOn,
            from: s.fromAddress, subject: s.subject,
          })),
        },
      };
    } catch (err) {
      ctx.log.error({ err }, 'ventures-suggestions failed');
      return { success: false, error: 'The suggestions could not be read just now' };
    }
  }
}
