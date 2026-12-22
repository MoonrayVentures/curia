# Posting approved books rows to QuickBooks from Curia

Status: **design for review.** No posting code yet. It writes real entries into the owner's books, so the choices below
need the owner's decision before anything is built. Follows ADR-061 ("posting is the next phase"), ADR-077 (how Curia
already writes expense reports to QuickBooks) and ADR-101 (rows sent unreconciled).

## The problem

On the Books page the owner reviews a batch and presses **Approve selected**. That records a decision on each row and
nothing else. The posting to QuickBooks is done by a separate program, the poster in `books/posting.py` of the
`mowmowaccounting` repo, which runs on the Mac mini: it pulls `GET /books/batches/approved`, posts each row, and reports
back with `POST /books/batches/:id/results`.

ADR-061 moved the weekly run (files in, batch out) into Curia and left posting on the Mac mini. The production logs show
the Mac mini has not called any `/books/*` route for the 30 days Railway keeps. So an owner approves rows, the page shows
"Approved", and nothing reaches QuickBooks. Nothing on the page says rows are waiting for something that is not running.

## Goals

1. Approved rows are posted to QuickBooks by Curia, with no other machine in the loop.
2. **Nothing is ever created twice**, and nothing is posted that the owner did not approve.
3. The posting rules stay exactly those the poster has today (listed below), so books posted from Curia look the same.
4. The page says what is happening to every approved row: waiting, posting, posted (with the QuickBooks id), failed,
   or enter-by-hand, each with its reason.

Not in scope: month-end journal entries (`books/month_end.py`, a separate flow, still run from the Mac mini), changing
how the weekly run categorises rows, retiring the Mac mini's other jobs, the books monitor's "Mac mini went quiet" alert.

## What exists

| Piece | Where | Reuse |
|---|---|---|
| Approved rows, merged with the owner's edits, handed out once (`offered_at`) | `BatchStore.approvedForPosting` | yes |
| Results per row: posted locks the row; failed and manual return it to pending; skipped closes it | `BatchStore.recordResults` | yes |
| One QuickBooks connection that refreshes its own tokens, `api(method, path, params, body, signal)` | `QboConnection` | yes |
| QuickBooks lists (accounts, classes, locations, tax codes, vendors) read live and cached a minute | `ExpenseQboLists`, `queryAll` | yes, for the lookups |
| A crash-safe write to QuickBooks: attempt saved first, entry searched for before sending, bounded write, request id kept, answer compared, "unclear" never assumed | `src/expenses/qbo-send.ts` (ADR-077) | the pattern to follow |
| A recurring tick that runs only when something is waiting | `BooksRunner` (5 minutes) | same shape |
| The posting rules | Python only: `build_entry`, `Refs`, the chart of accounts, `config/accounts.yaml`, the rules' balance-sheet types and location | see decision 1 |

## The rules to keep (from `books/posting.py`)

- Post only rows that are approved; the owner's edits are already merged in.
- A row already matched to an entry in QuickBooks (`qbo_status` "already booked" or "TIMING") is never posted.
- A row never compared with QuickBooks (`qbo_status` null) is not posted: it is returned as enter-by-hand.
- A row with an open blocking flag is posted only when the owner sent it unreconciled naming every open flag; a
  `row_error` is never posted. The QuickBooks memo says it was sent unreconciled and why.
- It needs a category. A balance-sheet category, a card refund, a line for a location that requires a class and has none, and a transfer with no
  other leg are returned as enter-by-hand with the reason, never guessed at.
- Transfers: one entry per pair, from the paying side; the receiving side is skipped as covered.
- Names are looked up in QuickBooks (account, class, location, tax code); one match is needed, so a missing or
  ambiguous name is enter-by-hand. A missing vendor is created only when the row is actually posted, never in a preview.
- One row's failure never stops the others. An authorisation failure stops everything and says to press Connect.
- The memo is `From RBC download – Row <id>` plus the unreconciled note; the row id is the request id.

## Decisions for the owner

**1. Where do the rules live?** (recommended: B)

| | A. Port to TypeScript in Curia | B. A new stateless service endpoint |
|---|---|---|
| How | Re-implement `build_entry` in `src/books/`, with the chart of accounts and account list copied in as data | `POST /v1/post-plan` on the books service: Curia sends the approved rows and the QuickBooks lists; the service returns, per row, the entry to create, or enter-by-hand, or skipped |
| Rules in one place | No: two copies that must be kept in step | Yes: the rules the weekly run already uses |
| QuickBooks credentials | Curia only | Curia only: the service stays stateless, with no QuickBooks access (ADR-061) |
| Cost | A larger port, plus a way to keep the chart of accounts current | A small change in `mowmowaccounting` (make `Refs` read supplied lists), a new Curia client call, and a contract fixture |
| Risk | The two versions drift apart | A new dependency on the service for posting: if it is down, nothing posts, and the page says why |

**2. When does posting happen?** (recommended: staged)

1. *Preview only.* The page shows, for each approved row, the entry that would be created, or why it needs hand entry.
   Nothing is sent. Used for a few weeks alongside the Mac mini's results as a check.
2. *"Post approved rows" button.* The owner presses it, and rows are posted one at a time.
3. *Automatic.* A tick posts approved rows within about five minutes, as the Mac mini did. Controlled by a setting that
   is off until the owner turns it on, and off again at any moment.

**3. Is the Mac mini poster retired?** If both could post, the same row could be posted twice. The guard is that, once
Curia posts, `GET /books/batches/approved` returns no rows, so the old poster has nothing to post. (`recordResults` alone
is not enough: it accepts a `posted` result for a row that was handed out, so a late report from the old poster could be
recorded on top of Curia's own.) The books token routes for reading QuickBooks stay.

**4. Month-end entries** stay on the Mac mini for now.

## The design (with decision 1 = B)

```
approve (owner) ──▶ decision = approved
tick / button ──▶ claim approved rows ──▶ service: post-plan(rows, lists) ──▶ per row: entry | manual | skipped
                                                    │
        for each entry, one at a time:  save attempt ─▶ search QuickBooks for the row's memo ─▶ create (bounded,
        request id = row id) ─▶ compare the answer ─▶ record result ─▶ page shows it
```

**Claiming.** A new `BatchStore.claimForPosting` does what `approvedForPosting` does (rows approved, no result, not
held by an expense report) but only for rows with no live attempt, under the same lock, so the tick and the button
cannot claim a row twice.

**An attempt per row**, in a new table `books_row_sends` (`batch_id`, `row_id`, `request_id`, `entity`, `payload_hash`,
`status` sending | unclear | posted | failed, `attempted_at`, `qbo_id`, `company_id`): saved before QuickBooks is called,
as in `qbo-send.ts`. Rules, from ADR-077:

- Before a write, QuickBooks is searched for an entry whose memo carries this row's marker. Found: record it as posted
  and send nothing. Cannot be read: send nothing.
- The write has a time limit (60 seconds) and carries the request id.
- A timeout, a conflict or "too many requests" is **not** treated as "not created": the attempt is kept as unclear, and
  the row waits for a check. The check searches QuickBooks again; an unclear attempt is never retried blindly.
- The answer is compared with what was sent (entity, date, amount, account) before it is recorded as posted.
- Everything belongs to the QuickBooks company it was sent to, and is left alone while Curia is connected to another.

**Results** use the existing `recordResults`, so the page, the batch counts, the expense-report holds and "posted
locks the row" keep working unchanged. `unclear` is new: it shows as "Checking with QuickBooks" with a Check button.

**The page.**
- An approved row says "Approved, waiting to be posted to QuickBooks", or "Posting", with the entry's QuickBooks id once
  posted, or the reason it needs hand entry.
- A banner when QuickBooks is not connected, or the service is unreachable, or automatic posting is off ("Approved rows
  are waiting: press Post").
- The button label says how many rows it will post.

**Vendors.** Created only at post time, one at a time, with a request id `vendor-<name>`, as today.

## Tests

- Unit: every rule above, ported as test cases from `tests/test_posting.py` in `mowmowaccounting` (same inputs, same
  outputs), so any difference between the two is visible.
- Integration (real Postgres, a fake QuickBooks): a crash after the write and before the record is recorded as posted
  on the next check, not posted twice; an unclear attempt is never resent; two ticks do not claim a row twice; a posted
  row locks; a row held by an expense report is not posted; unreconciled rows carry their note.
- Contract fixtures shared with the service for `post-plan`.
- A run against a QuickBooks sandbox company before any production use. Whether Curia has one is an open question.

## Risks and things to verify before building

- **QuickBooks' request-id window.** The poster relies on a local ledger and the request id. How long QuickBooks
  remembers a request id is not confirmed here; the design therefore searches QuickBooks for the memo marker before every
  write and does not rely on the request id alone. Confirm that QuickBooks can search the memo of purchases, deposits
  and transfers (the expense work searches by reference number, which is a different field).
- **Rows posted by the poster but never reported.** If any exist, Curia would offer them again. The search for the memo
  marker catches them. Worth a one-time look at what QuickBooks holds for the last batch before turning posting on.
- **The service becomes a dependency of posting** (decision 1 = B). Its down time must show on the page, never fail
  silently.
- **Speed.** One QuickBooks write per row, in series, with a 60-second limit each: 200 rows can take minutes. The tick
  works in slices of 25 rows and the page shows progress.

## Plan

1. Preview: `post-plan` (service), the Curia client, the page's preview column. No writes.
2. Attempts table, the sender, the button, unclear and check. Run against a sandbox, then one real row.
3. The tick and the setting; `GET /books/batches/approved` returns nothing while Curia posts.
4. ADR (this decision), the books docs, and the CHANGELOG.
