import { describe, it, expect, vi } from 'vitest';
import { VenturesSuggestionsHandler } from './handler.js';
import type { ToolContext } from '../../../../src/skills/types.js';

describe('ventures-suggestions', () => {
  it('lists the waiting ones by number', async () => {
    const suggestions = vi.fn(async () => [{ number: 2, title: 'Sign', reason: '', projectName: 'Atlas', projectId: 'p', dueOn: null, fromAddress: 'a@example.com', subject: 'S' }]);
    const result = await new VenturesSuggestionsHandler().execute({ venturesAssistant: { suggestions } } as unknown as ToolContext);
    expect(result).toMatchObject({ success: true, data: { suggestions: [{ number: 2, project: 'Atlas', from: 'a@example.com' }] } });
  });
});
