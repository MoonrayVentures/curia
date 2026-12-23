import { describe, it, expect, vi } from 'vitest';
import { BooksRulesReadHandler } from './handler.js';
import type { ToolContext } from '../../../../src/skills/types.js';
import { createSilentLogger } from '../../../../src/logger.js';

const run = (over: Partial<ToolContext>) =>
  new BooksRulesReadHandler().execute({ input: {}, log: createSilentLogger(), ...over } as unknown as ToolContext);

describe('books-rules-read', () => {
  it('fails closed without the booksRuleAssistant capability', async () => {
    expect(await run({})).toEqual({ success: false, error: expect.stringContaining('booksRuleAssistant') });
  });
  it('returns what the assistant reads', async () => {
    const read = vi.fn().mockResolvedValue({ document: { accounts: [] }, unmapped: [], quickbooks: { connected: true } });
    expect(await run({ booksRuleAssistant: { read } } as never)).toEqual({ success: true, data: { document: { accounts: [] }, unmapped: [], quickbooks: { connected: true } } });
  });
  it('does not pass on the cause of a failure', async () => {
    const result = await run({ booksRuleAssistant: { read: vi.fn().mockRejectedValue(new Error('password=hunter2')) } } as never);
    expect(result).toEqual({ success: false, error: 'The books rules could not be read just now' });
  });
});
