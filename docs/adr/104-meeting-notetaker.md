# ADR-104: Meeting notes through Nylas Notetaker, triggered by inviting the assistant

Date: 2026-12-07

## Status

Accepted

## Context

The owner wants to invite the assistant to a meeting and get notes. Curia's voice channel only handles calls held in
its own console; it cannot join Google Meet, Zoom or Teams.

## Decision

- Use **Nylas Notetaker** (standalone API) as the meeting bot. Nylas already holds the mailbox connections, and the
  endpoint is available in the deployment's region.
- The **assistant's calendar** is the trigger. Code reads it every two minutes; no agent decides whether to join.
- A notetaker is sent only when the **principal is on the invitation** and it carries a Meet, Zoom or Teams link.
  Anyone can send the assistant an invitation, and each recording costs money and records other people.
- Code, not an agent, saves the transcript and emails the summary and action items to the principal only. What
  people said in a meeting is untrusted text and starts no agent turn.
- The bot records audio only and says in the meeting chat that it is recording.

## Consequences

- A second external dependency on Nylas, billed per recorded hour.
- The mailbox grant needs calendar access.
- The bot is a guest: a host may have to admit it. If nobody does, the principal is told there are no notes.
- Recordings stay with Nylas for its default 14 days. Transcript and minutes stay in Curia's documents.
- Informing participants and getting any consent the law requires remains the principal's responsibility.

## Rejected

- **Nylas calendar sync** (Nylas books bots for every event): it cannot apply the principal-on-invitation rule.
- **Parsing the invitation email**: reschedules and cancellations are already resolved on the calendar.
