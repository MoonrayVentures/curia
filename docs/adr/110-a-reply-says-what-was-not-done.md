# ADR-110: A reply to the owner always says what was not done

Date: 2026-12-11
Status: Accepted

## Context

The owner wants written confirmation of everything they ask for, each item done or not done and why, on the channel they
asked on. Only a prompt rule ("report what actually happened") guaranteed it. A turn that changes five to-dos and is
refused on one could still end in a reply that says nothing of the one (ADR-046: a prompt is the weakest rung).

## Decision

- The runtime keeps the calls of a turn that failed on a to-do or schedule write (`task-*` except `task-list`,
  `scheduler-create`, `-update`, `-cancel`), each with the to-do's title when the call gave one.
- A later success on the same item clears it, so a retry that worked is not reported as a failure.
- Before the reply goes out, on a turn whose reader is the principal's side, each failure the reply does not own up to
  is added under **Not done:** in plain words. A failure naming a title is owned up to only when the reply names that
  title and admits it; one without a title, when the reply admits any failure.
- The reply goes out on the channel the request came on, as every reply does.

## Not covered yet

- A to-do finished later by a background run, and a delegation that fails, still depend on the existing failure
  reply, which says only that the task could not be done (ADR-058 hides the specialist's wording on purpose).
  Written confirmation from those, on the originating channel, needs the task to remember its conversation and a
  rule to avoid telling the owner twice; it is the next step.

## Consequences

- A reply may carry a short "Not done" list the model did not write. It is only ever added, never replaces the model's text.
