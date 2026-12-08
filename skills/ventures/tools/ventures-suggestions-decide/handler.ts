// skills/ventures/tools/ventures-suggestions-decide/handler.ts — the owner's yes or no on to-do suggestions (ADR-106).
//
// `sensitivity: elevated`: only a live message from the principal can run it, so the email a suggestion came from cannot
// approve it.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';
import type { Approval } from '../../../../src/todo-suggestions/decide.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function approval(raw: unknown): Approval {
  const input = isRecord(raw) ? raw : {};
  return {
    number: Number(input['number']),
    ...(input['projectId'] === null || typeof input['projectId'] === 'string' ? { projectId: input['projectId'] } : {}),
    ...(typeof input['title'] === 'string' ? { title: input['title'] } : {}),
    ...(typeof input['dueOn'] === 'string' ? { dueOn: input['dueOn'] } : {}),
  };
}

export class VenturesSuggestionsDecideHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const assistant = ctx.venturesAssistant;
    if (!assistant) return { success: false, error: 'ventures-suggestions-decide requires venturesAssistant capability' };
    const add = Array.isArray(ctx.input['add']) ? ctx.input['add'].map(approval) : [];
    const dismiss = Array.isArray(ctx.input['dismiss']) ? ctx.input['dismiss'].map(Number) : [];
    try {
      return { success: true, data: await assistant.decideSuggestions(add, dismiss) };
    } catch (err) {
      if (err instanceof VentureError) return { success: false, error: err.message };
      ctx.log.error({ err }, 'ventures-suggestions-decide failed');
      return { success: false, error: 'The suggestions could not be changed just now' };
    }
  }
}
