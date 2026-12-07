# ADR-103: Contacts are assigned to projects by the owner, with domain suggestions

Date: 2026-12-06
Status: Accepted

## Context

Projects (`venture_nodes`) had no link to contacts, and email routing to projects (ADR-102) needs one. The
imported contacts have no organization filled in, and almost none has a knowledge graph node. Options considered:
store membership only as knowledge graph edges; let a model assign contacts on its own; or keep a table the owner
fills, with suggestions to make that quick.

## Decision

- Membership lives in `project_contacts`: many-to-many, with an optional role from a fixed list. The database is the
  record; the knowledge graph mirrors it and is never edited on its own (as with ADR-039).
- The mirror is one reconcile, run after each change and at startup: a `project` node per project with contacts, and a
  permanent edge from each contact's node (`team` → `works_on`, `advisor` → `advises`, `investor` → `invested_in`,
  otherwise `relates_to`, with the role on the edge). A contact without a node gets one (ADR-040). It removes only the
  edges it wrote.
- Only the owner writes it, from the console. Membership grants a contact no trust and changes no send permission.
- Review is by company email domain: one decision names an organization and optionally a project for everyone there.
  Personal and shared mail hosts are left out.
- Names are suggested by the fast model tier from the domain and its home page's title and description. A name no
  page or model settles is marked as read off the address. Nothing is written until the owner applies it.
- The home page fetch is an SSRF boundary, since anyone who emails the owner chooses a domain: https only, no IP
  literals, public addresses only (checked inside the connection's lookup), redirects rechecked.
- Applying fills a contact's organization only when it is empty or still holds that domain's earlier name.

## Consequences

- Most company contacts can be named and placed in one pass; personal addresses are added by hand.
- Naming sends domain names and public page text to the model provider, and fetches each domain's home page once.
- Contacts added later at a reviewed domain are not assigned automatically; the row is applied again.
- Email routing can use membership as a deterministic signal.
