# Books: posting to QuickBooks, rules and month-end, all in Curia

Status: **design, decisions made by the owner; no code yet.** It writes real entries into the owner's books, so it is
built in small stages, each reviewed, and nothing is sent to QuickBooks until stage 3. Follows ADR-061 ("posting is the
next phase"), ADR-077 (how Curia already writes expense reports to QuickBooks), ADR-101 (rows sent unreconciled) and the
Household Budget rules (`src/budget/rules.ts`, the Rules tab).

## The problem

On the Books page the owner reviews a batch and presses **Approve selected**. That records a decision on each row and
nothing else. The posting is done by a separate program, the poster in `books/posting.py` of the `mowmowaccounting`
repo on the Mac mini: it pulls `GET /books/batches/approved`, posts each row, and reports back.

ADR-061 moved the weekly run (files in, batch out) into Curia and left posting on the Mac mini. The production logs show
the Mac mini has not called any `/books/*` route for the 30 days Railway keeps, so approved rows sit unposted with
nothing on the page saying so. The month-end location run (journal entries that move amounts between locations) is also
Python, and its entries are posted the same way.

## Decisions (the owner's)

1. **Rules live in Curia, as one YAML document edited on a Rules tab**, the same as Household Budgets: stored in the
   database, checked when saved, with errors the owner can read. No copy of the rules stays in the Python repo for posting.
2. **Staged rollout** (preview, then a button, then automatic), and the page shows **which transactions were posted and
   which were not**, with the reason for each.
3. **The Mac mini poster is retired.**
4. **Month-end entries move into Curia too**: built, reviewed, approved and posted here.

## Goals

1. Approved rows, and approved month-end entries, are posted to QuickBooks by Curia, with no other machine in the loop.
2. **Nothing is ever created twice**, and nothing is posted that the owner did not approve.
3. The posting rules stay exactly those the poster has today (listed below), so books posted from Curia look the same.
4. The owner can always see, for every approved row: posted (with the QuickBooks entry), waiting, posting, failed,
   checking, or enter-by-hand, each with its reason.

Not in scope here: the weekly run's categorisation (see stage 7), and the books monitor's "Mac mini went quiet" alert,
which is removed when the poster is retired.

## What exists

| Piece | Where | Reuse |
|---|---|---|
| Approved rows, merged with the owner's edits, handed out once (`offered_at`) | `BatchStore.approvedForPosting` | yes |
| Results per row: posted locks the row; failed and manual return it to pending; skipped closes it | `BatchStore.recordResults` | yes |
| One QuickBooks connection that refreshes its own tokens | `QboConnection.api` | yes |
| QuickBooks lists (accounts with their types, classes, locations, tax codes, vendors), read live | `ExpenseQboLists`, `queryAll` | yes |
| A crash-safe write: attempt saved first, entry searched for before sending, bounded write, request id kept, answer compared, "unclear" never assumed | `src/expenses/qbo-send.ts` (ADR-077) | the pattern |
| One YAML rules document, checked on save, a Rules tab, the assistant proposing rule changes for approval | `src/budget/rules.ts`, `rule-store.ts`, `BudgetRulesPage.tsx` | the pattern |
| A recurring tick that runs only when something is waiting | `BooksRunner` (5 minutes) | same shape |
| The posting rules, and the month-end rules and calculation | Python only: `books/posting.py`, `books/month_end.py`, `books/month_end_read.py`, `config/accounts.yaml`, `config/month_end.yaml`, the chart of accounts | ported |

## The Rules document

One YAML document in a new table `books_rules` (one row, as `budget_rules`), a **Rules** tab on Books, saved only if it
parses and passes the checks (size limit, known keys, every name a string, every share a number between 0 and 1 that
sums to 1 where it must). Errors say what is wrong without quoting bank text. Saving is blocked, not "applied": rules
for posting take effect on the next post, never on rows already posted.

```yaml
accounts:                      # one per bank or card account in the files
  - id: <account id from the bank file>
    qbo_account: <name as QuickBooks shows it>
    kind: chequing | card | other
posting:
  balance_sheet_account_types: [...]    # a category of these types is entered by hand, never posted
  require_class_for_locations: [...]    # a line for one of these with no class is entered by hand
  memo: "From RBC download – Row {id}"   # the marker searched for before every write
month_end:                     # from config/month_end.yaml
  locations: {...}             # the business locations and their QuickBooks names
  accounts: {...}              # the accounts the entries use
  card_statement_ends: [...]   # a payment after the last date is flagged, never guessed
  payroll_split: {...}         # by year
  payroll_runs: [...]          # the API cannot see paycheques, so each run is listed
  shared_costs: {...}          # which costs are split by revenue, and which by a fixed share
```

The chart of accounts the poster reads from a CSV is **not** copied: account types come live from QuickBooks.
The weekly run's categorisation rules (31 category, 8 tax, 6 vendor files, plus class and location defaults) are the same
kind of data and will join this document in stage 7, so there is one place for all of them. Until then the service keeps
its own copy for the weekly run only.

## The posting rules to keep (from `books/posting.py`)

- Post only rows that are approved; the owner's edits are already merged in.
- A row matched to an entry already in QuickBooks (`qbo_status` "already booked" or "TIMING") is never posted.
- A row never compared with QuickBooks (`qbo_status` null) is not posted: enter by hand.
- A row with an open blocking flag is posted only when the owner sent it unreconciled naming every open flag; a
  `row_error` is never posted. The QuickBooks memo says it was sent unreconciled and why.
- It needs a category. A balance-sheet category, a card refund, a line that needs a class and has none, and a transfer
  with no other leg are entered by hand with the reason, never guessed at.
- Transfers: one entry per pair, from the paying side; the receiving side is skipped as covered.
- Names (account, class, location, tax code) are looked up in QuickBooks and need exactly one match. A missing vendor is
  created only when the row is actually posted, never in a preview.
- One row's failure never stops the others. An authorisation failure stops everything and says to press Connect.
- **Journal entries** (month-end): lines name accounts, locations and suppliers, resolved to ids; a supplier is never
  created; the journal number is at most 21 characters; a number already in QuickBooks is skipped.

## Sending (stage 3)

An attempt per row in a new table `books_row_sends` (`batch_id`, `row_id`, `request_id`, `entity`, `payload_hash`,
`status` sending | unclear | posted | failed, `attempted_at`, `qbo_id`, `company_id`), saved before QuickBooks is called,
as in `qbo-send.ts`:

- Before a write, QuickBooks is searched for an entry carrying this row's marker (its memo, or its journal number).
  Found: recorded as posted, nothing sent. Cannot be read: nothing sent.
- One write per row, in series, with a 60-second limit, carrying the request id (the row id, as the poster does).
- A timeout, a conflict or "too many requests" is **not** "not created": the attempt is kept as unclear and the row waits
  for a check, which searches again. An unclear attempt is never resent blindly.
- The answer is compared with what was sent (entity, date, amount, account) before it is recorded as posted.
- Everything belongs to the QuickBooks company it was sent to, and is left alone while Curia is connected to another.
- A new `BatchStore.claimForPosting` hands rows out under the same lock, once, so the tick and the button cannot both
  claim a row. Results use `recordResults`, so the batch counts, the expense-report holds and "posted locks the row" are
  unchanged.
- **Retiring the poster:** once Curia posts, `GET /books/batches/approved` returns no rows, so a poster still running
  somewhere has nothing to post. (`recordResults` alone would not stop it: it accepts a `posted` result for a row that was
  handed out.) The books token routes are removed in a later cleanup.

## The page

- Each approved row shows its state in the Decision column: *Approved, waiting to be posted*, *Posting*, *Posted* with the
  QuickBooks entry and when, *Checking with QuickBooks* (with a Check button), *Failed* with QuickBooks' message, or
  *Enter by hand* with the reason.
- A **Posting** view on Books answers "what went in and what did not": a table of every approved or posted row with its
  state, the QuickBooks entry type and id, and the reason; counts by state; filters (posted, not posted, needs me);
  per batch and per month; and a download of the list. Nothing here is a second source of truth: it reads the rows and
  attempts.
- Banners: QuickBooks not connected, or automatic posting off ("Approved rows are waiting: press Post").

## Month-end (stages 5 and 6)

The month-end run reads the month's figures from QuickBooks (card payments and statements, transfers, payroll
remittances, bill payments across locations, shared costs, revenue by location, the loan and chequing balances), builds
journal entries that move each amount between locations, checks that each location's lines balance (and, when a balance sheet is supplied, that
it stays in step), and offers the entries for review in the same batch page as the bank rows (a row per entry, flagged
as a journal entry, never auto-approved). Approved entries are posted by the same sender as a `JournalEntry`.

- The calculation is a pure function with no database or network, ported from `books/month_end.py`; the reader ported
  from `books/month_end_read.py` uses the QuickBooks connection Curia already has.
- Inputs the API cannot see (payroll runs, new card statement dates) are in the Rules document, with a clear flag when
  one is missing ("a payment after the last statement date is flagged, never guessed").
- Entries already in QuickBooks are recognised by journal number and skipped, so running a month twice changes nothing.

## Tests

- Unit: each rule above, **ported from the Python tests** (`tests/test_posting.py`, the month-end tests) as the same inputs
  and expected outputs, so any difference from the poster is visible. The month-end figures are checked by hand-worked
  cases, as the Python ones are.
- Integration (real Postgres, a fake QuickBooks): a crash after the write and before the record is recorded as posted on
  the next check, not posted twice; an unclear attempt is never resent; two ticks do not claim a row twice; a posted row
  locks; a row held by an expense report is not posted; unreconciled rows carry their note; the Posting view's counts
  match the rows.
- Console: the Rules tab (saves, refuses a bad document with its reason), the Posting view, the row states.
- A run against a QuickBooks sandbox company before any production use.

## Risks, and what to verify before stage 3

- **QuickBooks' request-id window** is not confirmed here. The design therefore searches QuickBooks for the memo marker
  or journal number before every write, and does not rely on the request id alone. Confirm that QuickBooks can search
  the memo (`PrivateNote`) of purchases, deposits and transfers; the expense work searches by reference number, a
  different field.
- **Rows the old poster posted but never reported**, if any, would be offered again. The marker search catches them.
  Look at what QuickBooks holds for the last batch before turning posting on.
- **Speed.** One write per row, in series: 200 rows can take minutes. Work is in slices of 25 and the page shows progress.
- **A wrong rule is posted at scale.** Hence the preview first, the sandbox, and one real row before a batch.

## Found while porting the poster (stage 2)

- **The poster looks vendors up in the wrong field.** `Refs.vendor` in `books/posting.py` reads a vendor's `Name`, but a
  QuickBooks vendor carries `DisplayName`, so no existing vendor is ever found, and every purchase would try to create one (and
  fail on a duplicate name once the vendor exists). The port looks in `DisplayName`, ignoring capitals as QuickBooks does. The
  Python poster should not be used for posting meanwhile (it is being retired).
- **Account types use two vocabularies.** The poster's chart of accounts is a CSV from QuickBooks' screen, which labels types
  "Accounts payable (A/P)", "Current assets", "Property, plant and equipment". QuickBooks' API says `Accounts Payable`,
  `Other Current Asset`, `Fixed Asset`. The port maps the API's types to the screen's labels (and also accepts the API's own
  type or subtype in the rules), so the converted rules work as written. A wrong mapping would send a row to the owner or
  post a balance-sheet row: the preview shows the decision for every row before anything is sent, so check it there.
- **Two cases the poster did not handle** now go to the owner with a reason: a zero amount, and a bank account the row names
  that is not in the books rules.

## Testing stage 3 yourself (the first real writes)

There is no QuickBooks sandbox, so the first posts go to the real books, one row at a time. Do this before trusting it with a batch:

1. **Look first.** On Books → Posting, read what every waiting row says it would do. Rows booked to a balance-sheet account
   must say "enter by hand". Fix the rules (or the row's category) until the previews are what you would do yourself.
2. **Pick one row** you are happy to see in QuickBooks: a small expense on a card with an existing vendor. Approve **only that
   row**. The button then says "Post 1 ready row".
3. **Press Post, then Post now.** Expect "Posted 1."
4. **Check in QuickBooks** (Banking or the account's register, on the row's date): one Purchase, the right amount, account,
   category, vendor, tax code and location, and the memo "From bank download – Row <id>". The Posting tab shows its
   QuickBooks id.
5. **Press Post again.** Expect "Posted 0." and still one entry in QuickBooks. This is the "never twice" check.
6. **If anything is wrong,** delete that one entry in QuickBooks, fix the rule, and try another row. Say what you saw.
7. Then a transfer pair, a deposit, and one row with a new vendor, one at a time. Only then a small batch.

If a post says "no clear answer", the row is shown as "Checking with QuickBooks": press **Check QuickBooks**. It is never
posted again until you have checked, and **Drop attempt** only frees the row after two minutes and a second search.

## Stages (stacked PRs, each reviewed)

1. **Rules:** `books_rules`, the validator, the Rules tab, the YAML seeded from the existing posting and month-end
   configuration. No QuickBooks writes.
2. **Preview** (built): the posting engine (TypeScript port of `posting.py`, its tests ported case for case), the Posting tab and row states. Reads QuickBooks, writes nothing.
3. **Sending** (built): attempts, the Post button with a confirmation, unclear and check and drop, the old poster's routes retired. One real row, tested by the owner (see above).
4. **Automatic:** the tick and its setting (off until turned on).
5. **Month-end, proposing:** reader, calculation and checks; entries arrive as review rows. No writes.
6. **Month-end, posting:** journal entries through the same sender.
7. **Weekly-run rules:** categorisation, tax, vendor, class and location rules join the Rules document; Curia sends them
   with each run, and the service stops reading its own files.

Each stage ends with an ADR update, the books docs and the CHANGELOG.

## Decided on 2026-12-22 (after review)

1. **The Rules tab's scope:** posting and month-end rules first; the categorisation rules stay in the service until stage 7.
2. **The assistant proposes rule changes**, exactly as the Budget assistant does: read and propose tools, a proposal the
   owner approves on a card in the console, and only the console applies it (ADR-074). This is stage 1b, stacked on 1a.
3. **No QuickBooks sandbox exists.** The owner tests stage 3 themselves, on their own books, when told: Claude says exactly
   when, with the one row to try and how to check it in QuickBooks. Nothing is posted before that.
4. **Month-end inputs** (payroll runs, new statement dates) are edited in the YAML first.

Stage 1 is split: **1a** the store, validator and Rules tab (the YAML is entered by the owner; no business data is kept in
the repository), **1b** the assistant's proposals. The overall decision is recorded in ADR-109.
