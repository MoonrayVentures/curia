# ADR-102: Phone triage classifies and routes mail to projects; ceo-inbox drafts; each project keeps its own rules

Date: 2026-12-06
Status: Accepted

## Context

Two email pipelines grew side by side.

- **Real-time triage** (`src/inbox-triage/`, `src/phone-inbox/`, `agents/email-classifier.yaml`) polls three
  hard-coded mailboxes every 30 seconds, classifies each message with a fast-tier model from sender, subject and
  preview, writes a Gmail label (Urgent, Needs a reply, FYI, Newsletter, Likely spam) and pushes the phone. It never
  drafts or sends.
- **ceo-inbox** (`agents/ceo-inbox.yaml`, `skills/ceo-inbox/`, `src/channels/email/`) runs hourly, works the unread
  inbox, re-classifies every message into six categories, archives or marks read, delegates, and drafts replies into
  the principal's own Gmail through `ceo_nylas_grant_id`. Curia cannot send from that mailbox (`send-draft` says so).
  Sending from Curia-owned mailboxes (`email_accounts`) goes through the outbound gateway: blocked-contact check,
  content filter, autonomy gate, escalation judge, disclosure review, relay budget, and `pending_approval` holds.

They overlap and conflict: both write the same labels; ceo-inbox archives "Needs a reply" mail, which removes it from
`/phone/inbox`; mail the phone side marks read never reaches ceo-inbox; and every message is classified twice.

Projects (`venture_nodes`, ADR-085) now exist, and the owner runs several businesses. Email needs to be routed to the
right project, handled by that project's rules, and sent or drafted from that project's mailbox. A mailbox can serve
more than one project. Standing rules today are one free-text markdown document (`/shared/inbox/rules.md`,
ADR-056) that a model interprets.

Alternatives considered:

- **Keep both pipelines and fix the label conflicts.** Cheapest, but the double classification and the two
  taxonomies stay, and nothing here knows about projects.
- **Let ceo-inbox do triage and routing, and drop the phone pipeline.** It is hourly, works on unread status, uses a
  standard-tier model per message, and cannot push in real time.
- **Let the `ventures` agent assign projects.** It is principal-only, read-and-propose-only (ADR-093, ADR-096), runs on
  the standard tier with a long budget, and cannot write an assignment. Routing is a cheap, frequent decision.
- **Send from the principal's personal Gmail.** Rejected: the gateway's checks are built around Curia-owned
  mailboxes, and the mailbox is the owner's own identity.

## Decision

1. **Triage is the single classifier.** `email-classifier` and the watcher decide a message's group. Its label and a
   per-message state record are the handoff to drafting. ceo-inbox stops classifying and acts on labelled mail
   (Needs a reply, Urgent) that has no recorded action. Its sent-observe and voice-learn jobs stay.
2. **Mailboxes are a registry linked to projects.** A `mailboxes` table (address, provider, grant secret, owner kind,
   capabilities read, triage, draft, send) replaces the three separate grant systems. A `project_mailboxes` link
   connects a mailbox to a project, many to many. Any mailbox linked to a project is triaged. **A project does not
   inherit its parent's mailboxes**; links are explicit.
3. **Project assignment lives in the triage pipeline, in this order:** the mailbox's candidate projects (one
   candidate, or a default link, assigns it); the thread's existing project; deterministic routing rules; a
   fast-tier model call only when two or more candidates remain; otherwise unassigned. A tie between rules is
   unassigned, never a guess. The `ventures` agent supplies project context and proposes routing hints and rules; the
   owner applies them.
4. **Unassigned mail is a first-class bucket.** It is still classified, labelled and pushed (group does not wait for a
   project), only global rules apply, and no draft is made until a project is set. The phone's review cards gain a
   project picker, and the choice is saved as a routing hint for that sender or domain. Newsletter and spam need no
   project.
5. **Rules are YAML, per project, layered.** One document per project
   (`/shared/projects/<project>/inbox-rules.yaml`) and one global document (`/shared/inbox/rules.yaml`). Two kinds:
   deterministic `match` rules, evaluated in code before any model call, and free-text `judgment` rules passed to the
   model as context. Resolution order: per-sender entity-context instruction, the assigned project's rules, ancestor
   projects' rules nearest first (rules inherit; mailboxes do not), global rules, model default. A child overrides or
   disables an inherited rule by `id`. `/shared/inbox/rules.md` is read alongside the YAML until converted, and
   converts on first edit.
6. **No agent writes a rule.** The assistant proposes; the owner applies (ADR-073, ADR-093). Email text never becomes a
   rule. Rules are schema-validated on write (project exists, ids unique, references resolve) and a proposed rule can
   be replayed against recent mail without a model call before it is applied. Each decision stores the rule ids and
   document versions it used.
7. **Rules reach agents by injection, not pinning.** The dispatcher puts only the assigned project's rule chain into
   the drafter's task (ADR-046, injection with its trigger). A draft never sees a sibling project's rules or context.
8. **Drafts first; sending uses the existing gateway unchanged.** "Needs a reply" mail stays on the phone after a
   draft exists, marked "draft ready". Each project-mailbox link has a `send_mode`: `draft_only`, `ask` or `auto`
   (default `draft_only`). It applies to the mailbox the mail goes out from, the link's `reply_from_mailbox_id`, or the
   linked mailbox itself when that is empty. The effective mode is the strictest of that sender's `can_send` ceiling,
   the link's `send_mode`, the matching rule's `send`, and the outbound gateway's own gates. A principal mailbox
   never sends, so a project that watches the owner's Gmail and may send names the EA's mailbox as its reply-from.
   Pointing a link at a sender that cannot send, or removing the sender, lowers the mode to `draft_only`. `auto` is a
   request: the autonomy score, judge, disclosure review and relay budget still apply, and a rule can add restriction
   but never remove a gate. `send-draft` and `isPrincipalOriginated` (ADR-017) are unchanged.
9. **The EA gets its own mailbox, and who answers inbound mail is a per-project setting.** A separate Curia-owned
   account (an `email_accounts` row) is the EA's identity: people email it, and the coordinator answers, as today.
   That inbox is not project mail and stays outside the project registry. The owner's personal mailboxes stay read,
   triage and draft only, and the EA mailbox is where their sends go out from. Each project-mailbox link carries
   `inbound_handling`: `triage` (default; Curia sorts, labels and drafts and nothing answers the sender) or
   `conversational` (the coordinator replies). `conversational` is allowed only on a mailbox that can send. A
   mailbox is polled for triage only while at least one linked project wants `triage`. Because one mailbox can serve
   several projects, a project's setting applies after the message is assigned to it, so routing has to run before the
   email adapter hands a shared mailbox's mail to the coordinator (a later phase). The owner is given delegate access
   to the EA mailbox and watches its Sent folder, alongside the audit log.
10. **Project labels are written to Gmail** as nested labels (`Project/<name>`), and as categories or folders for
    Outlook.

## Consequences

- One model call classifies each message, and ceo-inbox's standard-tier model runs only for mail that needs action.
  Cost falls.
- Rules for the common cases become deterministic, testable and free, and can be dry-run before they apply. The model
  handles only what no rule decides.
- A wrong project assignment sends a draft in the wrong business's voice. Drafts stay drafts by default, show their
  project, and an uncertain assignment becomes unassigned rather than a guess.
- Mail marked read as spam or a newsletter never reaches drafting, so a wrong call is not caught by a second pass.
  The 0.6 confidence floor stays and every such decision is logged.
- `agents/ceo-inbox.yaml` changes substantially: classification, mark-read and archive end-state steps move out of
  the prompt. This is done behind a flag, coordinated with the upstream maintainer, to limit merge conflicts.
- New work: the `mailboxes` and `project_mailboxes` tables, extending `triage_items` with project, routing path, rule
  versions and state, a `mailbox` input on the `ceo-inbox-*` tools, `account` on `email-send` for new threads, project
  label handling (including rename and archive), a project picker on the review cards, and a Rules tab per project.
  Migration numbers must be allocated after the Projects migrations (149 to 157 and later) and checked for unique
  prefixes after every rebase.
- Project labels in Gmail mean a project rename or archive has to rename or clean up labels.
- `phone-inbox-service.ts`, `watcher.ts` and `email-classifier.yaml` carry stale comments ("every 15 minutes", "tagged
  by ceo-inbox") that should be corrected with the change.
- Open questions that do not change the decision: whether the phone's personal grant and `ceo_nylas_grant_id` are the
  same Gmail account (the vault was not read); whether a shared EA mailbox shows a distinct From address per project,
  for example through Gmail "Send mail as" aliases (check what Nylas supports first); and which monitoring extras to
  add (a daily digest of what the EA sent, drafted and held; an alert on send volume or new recipients).
- The working plan, phases and risks are in `docs/wip/2026-12-06-unified-email-pipeline.md`.
