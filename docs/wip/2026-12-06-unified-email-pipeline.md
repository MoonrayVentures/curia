# Unified email pipeline: phone triage classifies and routes, ceo-inbox drafts

Date: 2026-12-06
Status: Proposal, for review. No code written.

## Goal

Keep the real-time phone triage (`src/inbox-triage/`, `src/phone-inbox/`, `agents/email-classifier.yaml`) as the
only classifier. Use the ceo-inbox drafting machinery (`skills/ceo-inbox/`, `skills/email/`, the outbound gateway)
to draft and, when allowed, send. Add Projects (`venture_nodes`) as a routing and rules dimension: each project has
its own mailboxes and its own rules.

## What exists today

- **Triage (phone side).** `InboxWatcher` polls every 30 s, `AgentClassifier` runs `email-classifier` (fast tier),
  the label is written, the phone is pushed. Three hard-coded mailboxes (`PHONE_INBOX_ACCOUNT_IDS`) with
  `phone_inbox_grant_*` secrets.
- **Acting (ceo-inbox).** Hourly cron, work queue = unread inbox mail, re-classifies everything into six
  categories, archives or marks read, drafts into the principal's Gmail through `ceo_nylas_grant_id`. Cannot send
  from that mailbox.
- **Sending (Joseph's infra).** Only from `email_accounts` rows (grant at `channel.email.<name>.nylas_grant_id`).
  `email-draft-save` (low), `send-draft` (principal-directed, `isPrincipalOriginated`, ADR-017), `email-reply` and
  `email-send` (medium, autonomy score 70+). All pass the OutboundGateway: blocked contacts, content filter,
  autonomy gate, escalation judge, disclosure review, relay budget. A hold becomes a `pending_approval`.
  `email-send` accepts `account` only with `reply_to_message_id`, so new threads go from the primary account.
- **Rules.** `/shared/inbox/rules.md`: `##` sections with `When` / `Do` / `Status`, free text, read by both agents
  through `pinned_context` (ADR-056). Precedence: per-sender entity-context instructions, then rules; most cautious
  classification wins.
- **Projects.** `venture_nodes` (migration 149, ADR-085): a tree of businesses with a vision, goals, rocks, issues,
  scorecards, meetings. The `ventures` agent reads and proposes only (ADR-093). Nothing links email to a project.
- **Overlaps and conflicts.** Both pipelines write `Urgent`, `Needs a reply`, `FYI, no action needed`. ceo-inbox
  archives "Needs a reply" mail after drafting, which removes it from `/phone/inbox`. Mail the phone side marks read
  (newsletter, spam) never reaches ceo-inbox. Comments still say the sweep runs "every 15 minutes"; it is hourly.

## Decisions taken

1. Triage is the single classifier. Its label and a per-message state record are the handoff to drafting.
2. Mailboxes can belong to several projects. Any mailbox linked to a project is triaged.
3. Project assignment lives in the triage pipeline (rules, then a fast-tier call). The `ventures` agent supplies
   context and proposes rules; it does not assign routine mail.
4. Unassigned mail is a first-class bucket: still classified and pushed, global rules only, no draft until assigned.
5. "Needs a reply" mail stays on the phone after a draft exists, marked "draft ready".
6. Drafts first. Sending uses Joseph's gateway unchanged. `send: auto` exists in the schema, off by default.
7. Rules: YAML per project, deterministic `match` rules and free-text `judgment` rules. `rules.md` is read alongside
   until converted. Coordination with Joseph on `agents/ceo-inbox.yaml` is handled offline.

## Data model

New tables (take the next free migration numbers after the Projects work; run `ls src/db/migrations | sort` and
check prefixes are unique after every rebase).

```
mailboxes
  id, address, provider, grant_secret_key, owner_kind ('principal' | 'agent'),
  can_read, can_triage, can_draft, can_send, enabled
  -- the three existing grant systems become rows: email_accounts (agent, sendable), ceo_nylas_grant_id
  -- (principal, draft-only), phone_inbox_grant_* (principal, read + triage)

project_mailboxes
  project_id -> venture_nodes, mailbox_id -> mailboxes, is_default, routing_hints jsonb,
  send_mode ('draft_only' | 'ask' | 'auto'), reply_from_mailbox_id (nullable -> mailboxes; the sender),
  inbound_handling ('triage' | 'conversational')
  -- many to many; a mailbox with exactly one link, or a default link, never produces unassigned mail

triage_items  (extends the existing item store)
  account/mailbox, message_id, thread_id, group, confidence,
  project_id nullable, routing ('thread' | 'rule' | 'model' | 'default' | 'single' | 'unassigned'),
  routing_confidence, candidates jsonb,
  rules_applied jsonb ([{ rule_id, doc, version }]),
  state ('classified' | 'awaiting_project' | 'acting' | 'drafted' | 'failed'),
  draft_ref nullable (mailbox_id + draft_id), updated_at
```

## Routing a message

1. **Candidates.** Projects linked to the mailbox. One candidate: assign it, done.
2. **Thread.** If the thread is already assigned to a project, inherit it.
3. **Routing rules.** Deterministic `match` rules from each candidate whose `then` sets `project`. One match
   assigns. Several matches: unassigned, candidates recorded.
4. **Model routing.** Only with two or more candidates and nothing decided yet. A fast-tier call sees each
   candidate's name, a short vision summary, its routing hints and known contacts. Below the confidence floor:
   unassigned.
5. **Classify** once, with the rule chain for the assigned project (own, ancestors nearest first, global).
   `match` rules run in code before the model; `judgment` rules go into the classifier task. Unassigned mail gets the
   global rules only.
6. **Record** project, routing path, rule ids and document versions in `triage_items`.

Group classification does not wait for routing. Push behavior is unchanged.

## Unassigned bucket

- State `awaiting_project`. Newsletter and spam do not need a project.
- "Needs a reply" waits: no draft until a project is set.
- The phone's existing review cards gain a project picker (candidates first). The choice is saved as a routing hint
  for that sender or domain, as "remember this sender" does for groups today.
- Choosing a project moves the item to `acting`, and drafting runs.

## Rules (per project, YAML)

Documents (working documents, section-edit with optimistic concurrency, console editor):

- `/shared/projects/<project>/inbox-rules.yaml` per project
- `/shared/inbox/rules.yaml` global
- `/shared/inbox/rules.md` still read until its rules are converted (conversion on first edit; the
  `migrate-standing-rules` script is the pattern)

Resolution order: per-sender entity-context instruction, then the assigned project's rules, then ancestors' rules
(nearest first), then global, then the model default. A child can override or disable an inherited rule by `id`.

Sketch:

```yaml
version: 1
project: acme-retail
inherits: true
defaults:
  draft:
    from: ops@acme.example
    signature: acme-ops
    tone: concise, friendly
  send: draft_only            # draft_only | ask | auto; can only tighten what the gateway enforces

rules:
  - id: supplier-invoices
    match: { from_domain: [supplier.example], subject_contains: [invoice] }
    then:  { group: seen, project: acme-retail, label: Invoices, push: false }
  - id: wholesale-quote-requests
    match: { subject_contains: [quote, RFQ] }
    then:
      group: drafted
      draft: { instructions: "Use the Q4 price list; never promise delivery dates." }
  - id: board
    judgment:
      when: "A board member asks for figures or a decision"
      do:   "Treat as urgent and draft nothing; escalate."
```

By stage:

| Stage | Reads | May set |
|---|---|---|
| Routing and triage | `match` rules, `judgment` rules as context | group, project, label, push, mark read |
| Drafting | `draft` defaults and `draft.instructions` of the assigned chain | sender mailbox, signature, tone, guidance, skip draft |
| Sending | `send` | `draft_only`, `ask`, `auto` |

`send: auto` is a request only. The autonomy score, judge, disclosure review and relay budget still apply. Rules can
add restriction, never remove a gate.

Safety and authoring:

- No agent writes a rule. The assistant proposes (ADR-073, ADR-093 pattern); the owner applies. Email text never
  becomes a rule.
- Schema-validated on write: `project` exists, `id`s unique, mailbox and project references resolve. A bad document
  is rejected whole.
- Dry-run: replay a proposed rule against the last N messages, deterministic and free of model cost.
- Every decision records rule ids and document versions in `triage_items`.
- Inject by trigger (ADR-046): the dispatcher puts only the assigned project's chain into the drafter's task. Rules
  and context from sibling projects are never visible to a draft.

## Phases

Each phase leaves the system working. Behavior-suite runs only for touched cases and only after cost sign-off.

1. **Mailbox registry.** `mailboxes`, `project_mailboxes`. Existing grants become rows, old paths keep working. Phone
   routes read mailboxes from the registry. Move one mailbox at a time.
2. **State record and routing.** Extend `triage_items`. Implement the routing order, the unassigned bucket and the
   phone project picker. No change to ceo-inbox yet. Taxonomy: map the classifier's groups to ceo-inbox's.
3. **Rules.** YAML schema, validator, resolution and inheritance, `match` evaluation in code, `judgment` injection,
   `rules.md` read alongside, dry-run replay, propose and apply flow, Rules tab per project in the console.
4. **Label-driven acting.** ceo-inbox's queue becomes "labelled Needs a reply or Urgent, no recorded action".
   `ceo-inbox-*` tools take a `mailbox` input so drafts land where the mail arrived. Project context
   (vision, goals, rocks, open issues) is added to the drafter's task. Remove classification steps, mark-read and
   archive end-state rules from the prompt. Behind a flag (for example `ceo_inbox/label_driven`) to limit merge
   conflicts with upstream.
5. **Drafts and sends.** "Needs a reply, draft ready" on the phone. For Curia-owned mailboxes, `send-draft` and the
   gateway as is; let `email-send` take `account` for new threads. For principal mailboxes, draft-only with a link
   to the Drafts folder. Per-project `send` policy.
6. **Retire duplicates.** Remove the ceo-inbox hourly classification cron, keep sent-observe and voice-learn. Fix the
   stale "15 minutes" comments. Write ADRs: triage as single classifier; mailbox-to-project model; project rule
   documents.

## Risks

- A wrong project assignment puts a draft in the wrong business's voice. Drafts stay drafts; the draft shows its
  project.
- Mail wrongly marked read as spam never reaches drafting. Keep the 0.6 confidence floor; log every spam or
  newsletter decision.
- Cross-project disclosure. Only the assigned node and its ancestors feed a draft. Needs an explicit test.
- Double drafts on retry. The state record and `source_message_id` dedupe prevent them.
- Upstream drift in `agents/ceo-inbox.yaml`. Flag plus the offline coordination with Joseph.
- Migration number collisions with the Projects migrations (149-157 on `origin/main`).
- `work-outlook` may block third-party access: it is shown as not syncing and gets no drafts.

## Decisions added 2026-12-06 (second round)

- A project does not inherit its parent's mailboxes. Mailbox links are explicit per project. (Rules still inherit
  up the tree; mailboxes do not.)
- Project labels are written to Gmail (nested `Project/<name>`; Outlook categories or folders for Outlook).
- Sendable versus draft-only is a setting on each project-mailbox link (`project_mailboxes.send_mode`:
  `draft_only` | `ask` | `auto`). It applies to the sender: the link's `reply_from_mailbox_id`, or the linked mailbox
  when that is empty. The effective mode is the strictest of: the sender's `can_send` ceiling, the link's
  `send_mode`, the matched rule's `send`, and the outbound gateway. A principal mailbox never sends, so a project that
  watches the owner's Gmail and may send names the EA mailbox as reply-from. Removing or disabling that sender lowers
  the link to `draft_only`.
- The EA has its own inbox (the existing `email_accounts` row) where people email it and the coordinator answers. It
  stays outside the project registry. Per project-mailbox link, `inbound_handling` is `triage` (default) or
  `conversational`; `conversational` needs a mailbox that can send. Because routing happens after the email
  adapter's dispatch today, honoring this on a shared mailbox means moving project assignment ahead of that dispatch
  (a later phase).
- A separate EA mailbox is recommended (see the discussion in the session): Curia-owned `email_accounts` row for the
  EA identity, principal mailboxes stay read, triage and draft only.

## Phase 1b notes (built)

- `seedMailboxes` registers, at every boot and without changing existing rows: phone mailboxes that have a
  `phone_inbox_grant_*` secret (principal, triage, no send), `email_accounts` rows (agent, can send, not triaged), and
  `ceo_nylas_grant_id` as `ceo-inbox` (principal, drafts only, not triaged, because it may be the same Gmail as a phone
  mailbox). Only secret names are listed; the one value read is a phone mailbox's address.
- `startInboxTriage` takes its mailbox list from `triageMailboxes()` and falls back to the three phone mailboxes when the
  registry is empty or unreadable. Source account ids are the mailbox names, so stored triage state keeps its keys.
- A mailbox no project claims is still triaged (its mail will be the unassigned bucket); one whose every project is
  `conversational` is not.
- Not done: the `/phone/*` routes, the brief and the contacts import still validate accounts against
  `PHONE_INBOX_ACCOUNT_IDS`, so a fourth registry mailbox is triaged and labelled but its review cards cannot be acted
  on from the phone. That is the next step (replace the constant with a registry lookup).

## Project Email tab (built)

- `/api/ventures/nodes/:id/mailboxes` (list, link, change one setting, unlink) and `POST /api/ventures/mailboxes`
  (connect one of the owner's mailboxes by Nylas grant ID, checked with one read before saving). Owner session only.
- The list call re-runs the seeding, so an account added in Settings appears without a restart.
- A change restarts triage, so a newly connected mailbox is labelled from then on.
- Draft permission on a newly connected grant is assumed, not checked (checking would create a draft).
- Routing, rules, drafting and sending still do not read these settings, and the page says so.

## Open items

- Confirm in the vault whether `phone_inbox_grant_personal` and `ceo_nylas_grant_id` are the same Gmail account
  (not inspected; secrets were not read).
- Decide how a shared EA mailbox presents distinct project identities (one From address, or Gmail "Send mail as"
  aliases per project). Check what Nylas supports for aliases before choosing.
- Decide the monitoring set for the EA mailbox (delegate access, digest, alerts); see the session notes.
