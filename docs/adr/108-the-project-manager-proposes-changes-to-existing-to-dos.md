# ADR-108: The Project Manager proposes changes to existing to-dos, and the owner approves them

Date: 2026-12-10
Status: Accepted (extends ADR-096 and ADR-105)

## Context

The owner asked the assistant, in the web chat, to move due dates, change who a to-do is assigned to and mark a to-do
done. The Project Manager could only add to-dos (ADR-105) or propose additions (ADR-096), so it declined with
`cannot_edit_existing_tasks`, and the coordinator turned each refusal into a review task for the owner.

## Decision

- ventures-propose takes a new change kind, **`todo_update`**: `taskId` from ventures-overview's to-dos, and one or more
  of title, description, owner, dueOn, status (`open`, `done` or `cancelled`).
- It is a proposal like the others. The owner sees a card naming the to-do and what will happen to it, and nothing
  changes until they say yes or press Apply. They can untick it or change its due date on the card.
- Only a **to-do** of the **same business** can be named. A rock or goal task, another business's to-do, and one already
  finished are refused when the proposal is made. A finished to-do can only be reopened.
- ventures-overview now returns each open to-do's `taskId`.
- Only the owner's console applies a proposal, as before. Dropping or deleting still has no tool.

## How it is applied

A proposal is tried out when it is made, inside a transaction that is rolled back (ADR-096). The task store works on its
own connection and cannot join that transaction, so a `todo_update` is only **checked** in the trial, with the same
rules the store uses when it writes, and **made** straight after the apply transaction commits.

## Consequences

- If something goes wrong between the check and the write (a to-do finished by hand at that moment), the other changes
  are already kept and the reply says which to-do was not changed. This is a narrower guarantee than "all or none" for
  these changes, and the only place the guarantee is relaxed.
- The owner can be assigned or Curia, as everywhere else. Another person as assignee, reminders and scheduled emails
  are not part of this; the Project Manager says so.
- Changes still come only from the web chat, like every proposal.
