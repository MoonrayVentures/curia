// decide.ts — the owner's yes or no on a suggestion (ADR-106). The one place a suggestion becomes a to-do: the console
// page and the Project Manager both come through here.

import type { TaskRepo } from '../db/task-repo.js';
import type { TractionStore } from '../ventures/traction-store.js';
import { VentureError } from '../ventures/venture-error.js';
import type { Suggestion, TodoSuggestionRepo } from './repo.js';

export interface Approval {
  number: number;
  /** Left out: the project suggested. Null: no project, an ordinary task. */
  projectId?: string | null;
  title?: string;
  dueOn?: string | null;
}

export interface Decisions {
  added: Array<{ number: number; title: string; project: string | null }>;
  dismissed: number[];
  refused: Array<{ number: number; reason: string }>;
}

export interface DecideDeps {
  repo: Pick<TodoSuggestionRepo, 'claim' | 'release' | 'setTask'>;
  traction: Pick<TractionStore, 'createTask'>;
  tasks: Pick<TaskRepo, 'createTask'>;
}

const MAX_PER_CALL = 50;
const NOT_WAITING = 'No suggestion with that number is waiting';

export class SuggestionDecider {
  constructor(private readonly deps: DecideDeps) {}

  async decide(add: Approval[], dismiss: number[]): Promise<Decisions> {
    if (add.length + dismiss.length === 0) throw new VentureError('Nothing to decide');
    if (add.length + dismiss.length > MAX_PER_CALL) throw new VentureError(`At most ${MAX_PER_CALL} at a time`);
    const result: Decisions = { added: [], dismissed: [], refused: [] };
    for (const approval of add) {
      const suggestion = Number.isInteger(approval.number) ? await this.deps.repo.claim(approval.number, 'added') : null;
      if (!suggestion) { result.refused.push({ number: approval.number, reason: NOT_WAITING }); continue; }
      try {
        result.added.push(await this.add(suggestion, approval));
      } catch (err) {
        await this.deps.repo.release(approval.number);
        if (!(err instanceof VentureError)) throw err;
        result.refused.push({ number: approval.number, reason: err.message });
      }
    }
    for (const number of dismiss) {
      if (Number.isInteger(number) && await this.deps.repo.claim(number, 'dismissed')) result.dismissed.push(number);
      else result.refused.push({ number, reason: NOT_WAITING });
    }
    return result;
  }

  private async add(suggestion: Suggestion, approval: Approval): Promise<Decisions['added'][number]> {
    const projectId = approval.projectId === undefined ? suggestion.projectId : approval.projectId;
    const title = approval.title?.trim() || suggestion.title;
    const dueOn = approval.dueOn === undefined ? suggestion.dueOn : approval.dueOn;
    const description = `From an email by ${suggestion.fromAddress}: ${suggestion.subject}`.slice(0, 2000);
    if (projectId) {
      const made = await this.deps.traction.createTask({ todoNodeId: projectId }, { title, description, owner: 'owner', dueOn });
      await this.deps.repo.setTask(suggestion.number, made.taskId);
      return { number: suggestion.number, title: made.title, project: suggestion.projectId === projectId ? suggestion.projectName : projectId };
    }
    if (dueOn && !/^\d{4}-\d{2}-\d{2}$/.test(dueOn)) throw new VentureError('Due date must be YYYY-MM-DD');
    // Under no project it is an ordinary task for the owner, which the heartbeat never wakes.
    const task = await this.deps.tasks.createTask({
      agentId: 'coordinator', title, description, owner: 'ceo', source: 'ceo',
      ...(dueOn ? { dueAt: new Date(`${dueOn}T12:00:00Z`) } : {}),
    });
    await this.deps.repo.setTask(suggestion.number, task.id);
    return { number: suggestion.number, title: task.title ?? title, project: null };
  }
}
