# Books review

The weekly books run (on the Mac mini) turns the bank files into a **batch** of rows. Curia stores the batch, the owner reviews it on **Books** in the console, and the books agent pulls the approved rows, posts them to QuickBooks and reports what happened.

```
Mac mini ── POST /books/batches ──────────▶ Curia (books_batches, books_batch_rows)
                                              │  owner: edit, approve, skip on the Books page
Mac mini ◀── GET /books/batches/approved ─────┘
Mac mini ── POST /books/batches/:id/results ▶ Curia (posted / manual / failed / skipped per row)
```

## Rules

- A row applied to a company expense report is **held** ([expense reports](expense-reports.md)): it cannot be approved, `GET /books/batches/approved` leaves it out, a re-push does not change it, and it no longer counts as waiting for review. Removing the payment releases it.
- A row is stored exactly as pushed (`data`). The owner's changes live in `edits` (only `category`, `tax_code`, `location`, `class`, `payee`; text up to 200 characters) and are merged over `data` when read. Pushing the same batch id again adds new rows and refreshes the report, but never touches an edit, a decision or a result; a row's pushed data is refreshed only while it is still pending and not posted. A row repaying an expense report keeps its data, except `qbo_status`.
- Decision per row: `pending`, `approved`, `skipped`. A row with an open `needs_category`, `row_error`, `unpaired_transfer`, `amount_differs` or `date_differs` flag cannot be approved while it has no category. Approving several rows is all or nothing.
- **Send unreconciled** ([ADR-101](../adr/101-flagged-books-rows-can-be-sent-to-quickbooks-unreconciled.md)): the owner can approve a flagged row to be finished in QuickBooks. It must have an open blocking flag (otherwise approve it as usual), must not be matched to an entry already in QuickBooks (`qbo_status` `already booked` or `TIMING`), and needs a category that is the full name of an account in QuickBooks' live list. The open flag kinds are kept in `unreconciled` and handed to the agent; any other decision, or a `failed` or `manual` result, clears them. A pushed row's own `unreconciled` field is dropped.
- The agent only receives rows that are approved and have no result yet. Results: `posted` is final and locks the row (no edit, decision change or second result), and is recorded for any row the agent was handed, even if the approval has been undone; `failed` and `manual` send the row back to pending with the message shown; `skipped` closes it. Approving a row again clears an earlier failed or manual result.
- Row text comes from bank files and is untrusted: it is stored and returned as JSON and shown as plain text, never as HTML.

## Routes

Books token (`Authorization: Bearer <books token>`, same token as `/books/qbo/*`; 404 until one exists):

| Route | Body | Returns |
|---|---|---|
| `POST /books/batches` | `{batch: {batch_id, revision, rows: [...]}, report: {...}}`, up to 2000 rows and 2 MB; `batch_id` is 8 to 64 hex characters; every row needs string `id`, `amount`, `date`, `description` | `{ok, rows}` |
| `GET /books/batches/approved` | | `{batches: [{batch_id, rows: [row with edits merged, id included, and `unreconciled: [flag kinds]` on a row sent unreconciled]}]}` |
| `POST /books/batches/:id/results` | `{results: {rowId: {status: posted\|manual\|failed\|skipped, qbo_id?, entity?, message?}}}` | `{ok, recorded, ignored: [rowIds]}` (ignored: never handed over, already reported, or unknown) |

Signed-in owner (session cookie or bootstrap secret):

| Route | Body | Returns |
|---|---|---|
| `GET /api/books/batches` | | `{batches: [{batch_id, created_at, status, rows, pending, approved, skipped, posted, failed, manual, unreconciled, report}]}` |
| `GET /api/books/batches/:id` | | `{batch_id, created_at, status, report, rows: [{id, row, decision, result, edits, unreconciled}]}` |
| `PATCH /api/books/batches/:id/rows/:rowId` | `{edits: {category?, tax_code?, location?, class?, payee?}}` (null or empty removes an edit) | `{row}` |
| `POST /api/books/batches/:id/decide` | `{row_ids: [...], decision: approved\|skipped\|pending}` | `{ok, updated}` |
| `POST /api/books/batches/:id/send-unreconciled` | `{row_ids: [...]}` | `{ok, updated}`; 409 when QuickBooks cannot be read to check the accounts |

| `GET /api/books/posting` | | `{setup, counts, waiting, rows}`: every approved row and every row with a result (last 180 days, newest first, at most 500) with its state (`posted`, `waiting`, `manual`, `failed`, `skipped`) and why, and for a waiting row what posting it would create (`preview`). Reads QuickBooks and the books rules; sends nothing |
| `POST /api/books/posting/post` | | Posts the next approved rows (at most 25) to QuickBooks. `{ok, posted, failed, manual, skipped, unclear, more, stopped}`. 409 when a run is already going or QuickBooks cannot be read, 400 when the rules cannot be used. The only way anything is sent |
| `POST /api/books/posting/check`, `/drop` | `{batchId, rowId}` | Look in QuickBooks for an attempt with no clear answer (`{outcome: posted\|not_found}`), or forget one QuickBooks does not hold (only after two minutes and a second search) |
| `GET /api/books/rules` | | `{yaml, updatedAt}`: the books rules document ([ADR-109](../adr/109-books-posting-rules-and-month-end-move-into-curia.md)) |
| `PUT /api/books/rules` | `{yaml}` | `{ok, updatedAt}`; 400 with the reason when the document does not pass the checks (nothing is saved) |

| `GET /api/books/rule-proposals?conversationId=` | | `{proposal}`: the change to the rules the books assistant proposed in that chat, or null |
| `POST /api/books/rule-proposals/:id/apply`, `/discard` | `{conversationId}` | `{ok, changes}`; 409 when it is no longer waiting or a rule it names changed since (nothing is applied) |

The **Rules** tab on Books edits that document: `accounts` (the bank and card accounts and their QuickBooks names), `posting` (how a row is posted) and `month_end` (the month-end settings). It is one YAML text in `books_rules`, as the Household Budget's is in `budget_rules`; `src/books/rules/books-rules.ts` checks it. The assistant beside the tab (the books specialist, via the web chat) proposes changes with `books-rules-read` and `books-rules-propose`; each waits on a card and only the owner's Apply or "yes" saves it. Applying rewrites the text, so comments in it are not kept.

**Posting (ADR-109).** Curia posts approved rows itself, when the owner presses **Post** on the Posting tab; the Mac mini poster is retired, and `GET /books/batches/approved` now always returns no rows and `POST /books/batches/:id/results` answers 410. Rules for an attempt, from ADR-077: QuickBooks is searched for the row's memo (exactly `memo` with `{id}` filled, on the row's date) before anything is written; an attempt is saved in `books_row_sends` before QuickBooks is called; the write has a 60-second limit and carries the row's own request id; the answer is compared (date, amount) with what was sent; a timeout, conflict or "too many requests" is kept as **unclear**, never resent and never failed, until the owner presses Check; a refusal is believed only after QuickBooks is searched once more; a lost authorization stops the run and leaves the rows waiting. A new vendor is created only for a row about to be posted. Only a Purchase, a Deposit, a Transfer and a Vendor are ever written.

The **Posting** tab lists what happened to each approved row and what posting each waiting row would do (the entry, or why a person must enter it, or that it is already in QuickBooks), with filters and a download. The rules for a row (`src/books/posting/build-entry.ts`) are a port of the Python poster's; nothing is sent to QuickBooks yet.

Posting itself is built in stages (see `docs/wip/2026-12-22-books-posting-in-curia.md`); until then the Rules tab only stores the document.

Errors: 400 bad input or a row that cannot be approved (the message says why), 404 unknown batch or row, 409 the row is posted or no longer pending.

## Accounting graph snapshot

The books Mac mini keeps the rules in an Oxigraph graph (`mowmowaccounting`, `docs/graph.md`) and pushes a read-only snapshot for the Knowledge Graph page (ADR-059).

- `POST /books/graph` (books token) body `{"snapshot": {version?, generated_at?, nodes: [...], edges: [...]}}` returns `{ok, nodes, edges}`. Nodes: `id`, `type`, `label` required; optional `properties` (flat: text, numbers, booleans, null, short lists), `confidence` (0 to 1), `decayClass`, `source`, `sensitivity`, `createdAt`, `lastConfirmedAt`, `aliases`, `archived`. Edges: `id`, `sourceNodeId`, `targetNodeId`, `type`; optional `confidence`, `decayClass`, `source`, `createdAt`, `lastConfirmedAt`. Unknown fields, duplicate ids, edges to missing nodes, more than 5000 nodes / 20000 edges or more than 2 MB are refused with 400 and a message. Only the latest snapshot is kept (`books_graph_snapshot`).
- `GET /api/books/graph` (signed in) returns `{snapshot, received_at}` or `{empty: true}`.
- The page: Knowledge Graph → Accounting (`/kg?graph=accounting`). Rule nodes are rounded squares coloured by what they assign; proposed rules have a dashed outline, retired ones a struck-through label.


## Uploading bank files

The weekly RBC download files are uploaded on the **Books** page (drop or choose files). This needs no change to how people sign in: it is behind the same owner session as the rest of the console.

- `POST /api/books/uploads?name=<file name>` (session): the file is the raw request body (`application/octet-stream`, no multipart). Accepted: `.qbo`, `.ofx`, `.csv` up to 5 MB; OFX files must contain `OFXHEADER` or `<OFX>`, CSVs a delimiter in the first line; anything with a NUL byte is refused. The name is shown as plain text and never used as a path. The same bytes are never stored twice, even after the file was processed.
- `GET /api/books/uploads` (session): recent uploads and their state (no contents). `DELETE /api/books/uploads/:id` removes a file that has not been taken yet.
- The books agent uses the same routes as for the Drive folder: `GET /books/inbox` lists waiting uploads (plus Drive files if that folder is set up and working; a broken Drive never hides the uploads), `GET /books/inbox/:id/content`, `POST /books/inbox/:id/processed`. Marking an upload processed **deletes its bytes**; only name, size and SHA-256 are kept.
- Curia never opens or parses a file; the Mac mini does.
