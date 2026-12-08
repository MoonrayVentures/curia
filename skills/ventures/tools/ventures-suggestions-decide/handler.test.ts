import { describe, it, expect, vi } from 'vitest';
import { VenturesSuggestionsDecideHandler } from './handler.js';
import manifest from './tool.json' with { type: 'json' };
import type { ToolContext } from '../../../../src/skills/types.js';

describe('ventures-suggestions-decide', () => {
  it('runs only on a live turn from the principal', () => {
    expect(manifest.sensitivity).toBe('elevated');
  });

  it('passes only what was said: an absent project stays absent, null stays null', async () => {
    const decideSuggestions = vi.fn(async () => ({ added: [], dismissed: [], refused: [] }));
    const input = { add: [{ number: '3' }, { number: 4, projectId: null, dueOn: '2030-01-01' }], dismiss: [5] };
    await new VenturesSuggestionsDecideHandler().execute({ venturesAssistant: { decideSuggestions }, input } as unknown as ToolContext);
    expect(decideSuggestions).toHaveBeenCalledWith([{ number: 3 }, { number: 4, projectId: null, dueOn: '2030-01-01' }], [5]);
  });
});
