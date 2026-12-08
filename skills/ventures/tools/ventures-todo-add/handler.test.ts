import { describe, it, expect, vi } from 'vitest';
import { VenturesTodoAddHandler } from './handler.js';
import manifest from './tool.json' with { type: 'json' };
import { VentureError } from '../../../../src/ventures/venture-error.js';
import type { ToolContext } from '../../../../src/skills/types.js';

const ctx = (addTodos: unknown, input: Record<string, unknown>): ToolContext =>
  ({ venturesAssistant: { addTodos }, input, log: { error: vi.fn() } }) as unknown as ToolContext;

describe('ventures-todo-add', () => {
  it('runs only on a live turn from the principal, for the Project Manager', () => {
    expect(manifest.sensitivity).toBe('elevated');
    expect(manifest.allowed_callers).toEqual(['project-manager']);
  });

  it('passes the project and the to-dos through and returns what happened', async () => {
    const done = { added: [{ title: 'Call', owner: 'owner', dueOn: '2030-01-01' }], alreadyThere: [], refused: [] };
    const addTodos = vi.fn(async () => done);
    const todos = [{ title: 'Call' }];
    const result = await new VenturesTodoAddHandler().execute(ctx(addTodos, { businessId: 'abc', todos }));
    expect(addTodos).toHaveBeenCalledWith('abc', todos);
    expect(result).toEqual({ success: true, data: done });
  });

  it('says why when the store refuses, and hides anything else', async () => {
    const handler = new VenturesTodoAddHandler();
    expect(await handler.execute(ctx(vi.fn(async () => { throw new VentureError('No such business'); }), {})))
      .toEqual({ success: false, error: 'No such business' });
    expect(await handler.execute(ctx(vi.fn(async () => { throw new Error('connection reset'); }), {})))
      .toEqual({ success: false, error: 'The to-dos could not be added just now' });
  });
});
