# ADR-109: Posting to QuickBooks, the books rules and month-end move into Curia

Date: 2026-12-22
Status: Accepted

## Context

Approving rows on the Books page only records a decision. The poster that sends approved rows to QuickBooks
(`books/posting.py` in the `mowmowaccounting` repo) ran on the Mac mini, and the month-end location run is also Python.
ADR-061 moved the weekly run into Curia and left posting as "the next phase". Production logs showed the Mac mini had not
called Curia for the 30 days kept, so approved rows sat unposted with nothing on the page saying so.

Alternatives considered: restart the Mac mini poster (no code, but the machine is meant to be retired); put the posting rules
behind a new endpoint on the stateless books service (one copy of the rules, but the owner cannot see or edit them in
Curia, and posting depends on a second service).

## Decision

Curia posts approved rows, and month-end journal entries, to QuickBooks itself, and the Mac mini poster is retired. The
owner's decisions (2026-12-22):

- **The rules are data in Curia**: one YAML document edited on a **Rules** tab on Books, saved only when it passes the
  checks, the same as the Household Budget rules (`src/budget/rules.ts`). The assistant proposes changes for the owner to
  approve, as the Budget assistant does. The weekly run's categorisation rules join the document later (stage 7).
- **The books specialist proposes rule changes** (amends ADR-060), as ADR-074 does for the budget: it reads the rules,
  the QuickBooks names and the accounts in recent bank files that have no rule (`books-rules-read`), and proposes changes
  (`books-rules-propose`). A change names a path into the document and sets a value, adds to a list or removes from one; it
  records what was there, and if any of that differs when the owner applies it, nothing is applied. A proposal that would make
  the rules invalid is refused when it is made. It waits 24 hours on a card in the web chat; **only the signed-in owner's
  console applies it** ("yes" or Apply). The assistant has no way to apply one.
- **Writes follow ADR-077**: an attempt is saved before QuickBooks is called, QuickBooks is searched for the entry first,
  the write is bounded, and an unclear answer is never assumed.
- **Rollout is staged**: preview, then a button, then automatic (off until turned on). A **Posting** view shows which
  transactions were posted and which were not, with the reason.
- **Month-end entries** are built, reviewed, approved and posted in Curia.

- **Stage 2** ports the poster's per-row rules to `src/books/posting/` (its tests ported case for case) and adds a read-only
  preview and a Posting tab. Two differences from the poster, both fixes: vendors are found by `DisplayName`, and QuickBooks'
  account types are matched to the labels the rules use.

- **Stage 3** is the sender (`src/books/posting/posting-sender.ts`): ADR-077's rules for the rows of a bank file, a Post button
  with a confirmation, Check and Drop for an unclear answer, and the old poster's routes retired. The owner tests it on one
  real row first (no sandbox exists).

The plan, stages and open questions are in `docs/wip/2026-12-22-books-posting-in-curia.md`.

## Consequences

- Posting no longer depends on a machine that can go quiet unnoticed, and the page says what is happening to each row.
- Curia now writes entries into the owner's books on its own schedule once automatic posting is on. The staged rollout, a
  QuickBooks test before any use, and ADR-077's checks are what keep that safe.
- The posting rules exist in two places until the Python poster is deleted: it stops receiving rows when Curia posts.
- The weekly run still reads its own categorisation rules until stage 7.
