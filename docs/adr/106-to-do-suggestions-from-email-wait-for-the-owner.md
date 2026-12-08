# ADR-106: To-dos picked out of email wait for the owner

Date: 2026-12-08
Status: Accepted (follows ADR-105 and ADR-102; keeps ADR-096's rule for other people's text)

## Context

The owner wants the assistant to go through other people's email, work out what they need to do, and ask before adding
it. Which mailboxes are read should be the owner's choice, one at a time.

Alternatives:

- **Have the coordinator suggest as it handles inbound mail.** It sees only the assistant's own mailbox, its turns hold
  tools an email could try to steer, and nothing would persist what is waiting.
- **Hang it on phone triage (ADR-102).** Triage reads tagged, unread mail of the phone mailboxes only.
- **A separate reader with its own small model call**, writing only to a queue.

## Decision

- **`mailboxes.suggest_todos`** (migration 171), off by default. Turning it on starts from that moment: older mail is
  never read.
- A service reads each switched-on mailbox every 15 minutes and asks the fast tier about one email at a time. **The
  model has no tools**; its answer is cut to at most three short, single-line to-dos. Mail from the owner or the
  assistant, bulk mail and mailing lists are skipped without a model call. At most 25 emails a tick and 200 a day for
  each mailbox.
- A suggestion lands in **`todo_suggestions`** and nowhere else. Its project is the mailbox's default or only project,
  else the model's pick.
- The owner decides on **Projects → Suggested to-dos**, or by answering the once-a-day summary email: the Project Manager
  reads the waiting list and decides by number with an **elevated** tool (ADR-105), so the email a suggestion came from
  cannot approve it. Both ways go through one function.
- Approved with a project it is a to-do (manual-only, ADR-086); with none it is an ordinary task owned by the owner,
  which the heartbeat never wakes.

## Consequences

- Each email read costs one small model call. The switch and the caps are what bound it.
- Read mail is remembered by message id only; of a suggestion, the sender, subject and a one-line reason are kept.
- A mailbox without permission to read mail shows the reason beside its switch.
- A summary quotes senders' subjects. If the outbound checks refuse it, a version with only the count is sent.
