# ADR-101: Flagged Books rows can be sent to QuickBooks unreconciled

Date: 2026-12-05
Status: Accepted

## Context

Books review ([books-review.md](../dev/books-review.md)) holds back any row the books run could not settle: one with an
open `needs_category`, `row_error`, `unpaired_transfer`, `amount_differs` or `date_differs` flag. Curia lets such a row be
approved once it has a category, but the poster on the Mac mini (`books/posting.py` in `mowmowaccounting`) refuses every
flagged row and returns it as "enter by hand". So a row Curia could not reconcile could never reach QuickBooks, and the
owner could not choose to finish it there, with QuickBooks' own matching and Reconcile screen.

Alternatives considered:

- **Let an ordinary approval post a flagged row.** Rejected: approval would then mean two things, and a row approved
  before this change would start posting without the owner having chosen that.
- **A holding account (Uncategorized Expense, Ask My Accountant) for rows with no category.** Rejected by the owner: they
  choose the account on each row.

## Decision

- A separate owner action, **Send unreconciled** (`POST /api/books/batches/:id/send-unreconciled`), approves flagged rows
  and records the open flag kinds in `books_batch_rows.unreconciled`. Every other decision, and a `failed` or `manual`
  result, clears it; a posted row keeps it, so the page can say "Posted unreconciled".
- A row is sent only if it has an open flag (otherwise it is approved as usual), is not matched to an entry already in
  QuickBooks (`qbo_status` `already booked` or `TIMING`), and has an account that is in QuickBooks' live list, by the full
  name the poster looks it up by. All or nothing, like approving.
- `GET /books/batches/approved` hands such a row to the agent with `unreconciled: [flag kinds]`. That field comes only
  from the owner's choice: a value a pushed row carries under that name is dropped.
- The poster lets a row with `unreconciled` through its flag check, keeps every other safety rule, and writes the open
  flags into the QuickBooks memo (a separate change in `mowmowaccounting`).

## Consequences

- The owner can post any flagged row with an account of their choosing and reconcile it in QuickBooks; entries arrive
  uncleared.
- A row with an `amount_differs` or `date_differs` flag has a near match in QuickBooks, so sending it adds a second entry.
  The page warns before sending; matching the two up is left to the owner in QuickBooks.
- Until the poster is updated, a row sent this way comes back as "enter by hand", as before, and returns to review.
- Sending needs QuickBooks to be connected, to check the account; without it nothing is sent.
