// outcome-report.ts — a reply must say what was not done (ADR-110).
//
// The owner wants written word on everything they asked for, done or not. A prompt rule ("report what actually
// happened") was the only thing guaranteeing it, and a model that fixes four of five to-dos can still write a reply
// that is silent on the fifth. This keeps the failed calls of the turn and, before the reply goes out, checks that it
// owns up to each; any it does not mention are added in plain words.

/** Tools whose failure means something the principal asked for was not done. */
export function isOutcomeTool(name: string): boolean {
  if (name === 'task-list') return false;
  return name.startsWith('task-') || name === 'scheduler-create' || name === 'scheduler-update' || name === 'scheduler-cancel';
}

export interface NotDone {
  tool: string;
  /** What it was about, in the owner's terms, when the call said (a to-do title). */
  label?: string;
  /** Which item, so a later success on the same one clears it. */
  key: string;
  /** Why, as the tool put it. */
  error: string;
}

/** The to-do's title, if the call named one. */
export function labelOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const title = (input as Record<string, unknown>)['title'];
  return typeof title === 'string' && title.trim() !== '' ? title.trim().slice(0, 120) : undefined;
}

/** The item a call was about: the to-do's id, else its title, else the tool alone. */
export function keyOf(tool: string, input: unknown): string {
  const rec = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {};
  const id = rec['task_id'] ?? rec['id'] ?? rec['title'];
  return `${tool}:${typeof id === 'string' ? id : ''}`;
}

const WHAT: Record<string, string> = {
  'task-update': 'change a to-do',
  'task-complete': 'mark a to-do done',
  'task-create': 'add a to-do',
  'scheduler-create': 'set up a schedule',
  'scheduler-update': 'change a schedule',
  'scheduler-cancel': 'cancel a schedule',
};

/** An error as one short plain sentence: no code prefixes, no stack of causes. */
export function plainReason(error: string): string {
  const one = error.replace(/<[^>]+>/g, ' ').replace(/^(?:Failed to [a-z ]+:|Error:)\s*/i, '').replace(/\s+/g, ' ').trim();
  const cut = one.length > 160 ? `${one.slice(0, 157)}...` : one;
  return /[.!?]$/.test(cut) ? cut : `${cut}.`;
}

const ADMITS = /\b(?:couldn['’]?t|could not|can['’]?t|cannot|unable|wasn['’]?t able|weren['’]?t able|not able|failed|didn['’]?t|did not|not done|refus|declin|blocked|wouldn['’]?t|won['’]?t)\b/i;

/** The ones the reply does not own up to. A named to-do must appear by title; an unnamed one needs any admission. */
export function unreported(reply: string, failures: NotDone[]): NotDone[] {
  const lower = reply.toLowerCase();
  const admits = ADMITS.test(reply);
  return failures.filter(f => (f.label ? !(lower.includes(f.label.toLowerCase()) && admits) : !admits));
}

/** The reply with a plain list of what was not done added, or unchanged when it already says so. */
export function withNotDone(reply: string, failures: NotDone[]): string {
  const missing = unreported(reply, failures);
  if (missing.length === 0) return reply;
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const f of missing) {
    const line = `- I couldn't ${WHAT[f.tool] ?? 'do one of the things you asked'}${f.label ? ` (“${f.label}”)` : ''}. ${plainReason(f.error)}`;
    if (!seen.has(line)) { seen.add(line); lines.push(line); }
  }
  return `${reply.trimEnd()}\n\nNot done:\n${lines.join('\n')}`;
}
