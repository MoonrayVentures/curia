import { describe, it, expect } from 'vitest';
import { isOutcomeTool, keyOf, labelOf, plainReason, unreported, withNotDone, type NotDone } from '../../../src/agents/outcome-report.js';

const fail = (over: Partial<NotDone> = {}): NotDone => ({ tool: 'task-update', key: 'task-update:a', error: 'Failed to update task: Project to-dos can\'t be scheduled here', ...over });

describe('outcome tools', () => {
  it('counts to-do and schedule writes, not reads', () => {
    expect(isOutcomeTool('task-update')).toBe(true);
    expect(isOutcomeTool('scheduler-create')).toBe(true);
    expect(isOutcomeTool('task-list')).toBe(false);
    expect(isOutcomeTool('web-search')).toBe(false);
  });
  it('keys an item by id, then title', () => {
    expect(keyOf('task-update', { task_id: 'x' })).toBe('task-update:x');
    expect(keyOf('task-create', { title: 'Call Nick' })).toBe('task-create:Call Nick');
    expect(labelOf({ title: ' Call Nick ' })).toBe('Call Nick');
    expect(labelOf(null)).toBeUndefined();
  });
});

describe('what the reply leaves out', () => {
  it('adds a failure the reply never mentions', () => {
    const out = withNotDone('Done: items 3 to 6 are updated.', [fail({ label: 'Sunday reminder' })]);
    expect(out).toContain('Not done:');
    expect(out).toContain('“Sunday reminder”');
    expect(out).toContain('change a to-do');
  });
  it('leaves a reply that names the failed item and admits it', () => {
    const reply = 'I could not change “Sunday reminder”; the rest are done.';
    expect(withNotDone(reply, [fail({ label: 'Sunday reminder' })])).toBe(reply);
  });
  it('is not satisfied by naming the item when the reply claims it worked', () => {
    expect(unreported('Sunday reminder is updated.', [fail({ label: 'Sunday reminder' })])).toHaveLength(1);
  });
  it('accepts any admission when the call named no item', () => {
    expect(unreported('One of them failed.', [fail()])).toHaveLength(0);
    expect(unreported('All updated.', [fail()])).toHaveLength(1);
  });
  it('lists each failure once', () => {
    const out = withNotDone('Done.', [fail(), fail({ key: 'other' })]);
    expect(out.match(/I couldn't change a to-do/g)).toHaveLength(1);
  });
  it('changes nothing with no failures', () => {
    expect(withNotDone('All done.', [])).toBe('All done.');
  });
  it('states the reason in one short sentence', () => {
    expect(plainReason('Failed to update task: <task_error>Not allowed</task_error>')).toBe('Not allowed.');
    expect(plainReason('x'.repeat(300)).length).toBeLessThanOrEqual(161);
  });
});
