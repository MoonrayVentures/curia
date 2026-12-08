// todo-adder.ts — the one thing the projects assistant may write without a card: to-dos the principal asked for (ADR-105).
//
// Each goes through the same store as the owner's To-dos tab, so the limits and checks there hold here, and each is
// manual-only (ADR-086). One whose title is already open on the project is skipped, so a retried turn adds nothing twice.

import type { TractionStore } from '../traction-store.js';
import { VentureError } from '../venture-error.js';

export const MAX_TODOS_PER_CALL = 20;

export interface AddedTodos {
  added: Array<{ title: string; owner: string; dueOn: string | null }>;
  /** Already open on the project under the same title. */
  alreadyThere: string[];
  refused: Array<{ title: string; reason: string }>;
}

const sameTitle = (title: string): string => title.trim().replace(/\s+/g, ' ').toLowerCase();

export async function addTodos(
  traction: Pick<TractionStore, 'todos' | 'createTask'>,
  nodeId: string,
  todos: unknown,
): Promise<AddedTodos> {
  if (!Array.isArray(todos) || todos.length === 0) throw new VentureError('At least one to-do is required');
  if (todos.length > MAX_TODOS_PER_CALL) throw new VentureError(`At most ${MAX_TODOS_PER_CALL} to-dos at a time`);

  const open = new Set(
    (await traction.todos(nodeId))
      .filter(t => t.status !== 'done' && t.status !== 'cancelled')
      .map(t => sameTitle(t.title)),
  );
  const result: AddedTodos = { added: [], alreadyThere: [], refused: [] };
  for (const raw of todos as unknown[]) {
    const input = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const title = typeof input['title'] === 'string' ? input['title'] : '';
    if (open.has(sameTitle(title))) { result.alreadyThere.push(title); continue; }
    try {
      const made = await traction.createTask({ todoNodeId: nodeId }, {
        title: input['title'], description: input['description'], owner: input['owner'] ?? 'owner', dueOn: input['dueOn'],
      });
      open.add(sameTitle(made.title));
      result.added.push({ title: made.title, owner: made.owner, dueOn: made.dueOn });
    } catch (err) {
      // A refusal is about this to-do (a bad date, the open limit): report it and carry on with the rest.
      if (!(err instanceof VentureError)) throw err;
      result.refused.push({ title, reason: err.message });
    }
  }
  return result;
}
