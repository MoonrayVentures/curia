# ADR-105: To-dos the principal asks for are added without a proposal card

Date: 2026-12-08
Status: Accepted (narrows ADR-096; uses ADR-086, ADR-087, and the `elevated` gate of ADR-017)

## Context

The owner asks their assistant to put to-dos on a project from wherever they are, mostly by message or email. Under
ADR-096 the Project Manager can only propose, and only to the owner's web chat, so such a request either could not be
done or became an ordinary task: not on the project, and open to the backlog heartbeat.

A project to-do is already a `tasks` row linked to its project (ADR-087), so Tasks stays the one list of everything and
a project's to-dos are a slice of it. No second store is needed.

ADR-096's reason for the card still holds for text the owner did not write: anything saved from an email or a
spreadsheet persists and is later read as the owner's words.

## Decision

- The Project Manager gets **`ventures-todo-add`**: to-dos only, one project per call, at most 20, through the same
  store as the To-dos tab. A title already open on the project is skipped.
- The tool is **`sensitivity: elevated`**, so the execution layer runs it only on a live turn from the principal,
  including through `delegate`. A third party's message, a scheduled job and a woken task are refused in code.
- It is for to-dos the principal **asked** to have added. To-dos the assistant thought of while reading mail or a file
  are listed or proposed and wait for a yes. That line is drawn by the tool's description, not by code: on a live turn
  the code cannot tell a dictated to-do from a suggested one.
- Goals, rocks, issues, measurables, the vision and plan tasks still need the card.
- The Tasks page names each task's project and filters by it.

## Consequences

- Asking by message works from any channel on which the principal is recognised. What counts as "from the principal" is
  what every elevated tool already trusts; this does not add or tighten a check.
- A model that misreads a forwarded email on a live turn could add a to-do the owner did not ask for. It is manual-only,
  shown in the reply, and can be put away.
- Collecting to-do suggestions from third-party mail for approval is a separate step.
