# ADR-107: A knowledge graph node can be limited to named agents

Date: 2026-12-10
Status: Accepted

## Context

The owner wants every project in the knowledge graph, and wants to choose which agents can connect to each project's node.
Today nothing can do that. Seven agents search the graph with `memory-query` (calendar, ceo-inbox, contacts, coordinator,
email-classifier, meeting-debrief, research-analyst), and every one sees every node. A node's `sensitivity` is not a
control: `memory-query` takes an optional `max_sensitivity` that the calling agent picks itself, and the level is enforced
only on bulk exports and outbound mail (export controls, #201). Projects already reach the graph through the contact mirror
(ADR-103), so any of those agents can read a project's name and which contacts work on it.

Alternatives:

- **Mark project nodes `confidential`.** Rejected: it hides nothing from an agent that does not pass a ceiling.
- **A second graph for projects.** Rejected: contacts link to project nodes, and agents that may know about a project
  should find it in the same searches and see the same edges.
- **Filter in each tool.** Rejected: a new tool, or one that is forgotten, would leak. The filter has to sit where the
  agent's graph access is made, so a tool cannot skip it.

## Decision

- **`kg_nodes.audience text[]`.** `NULL` (every node today) means any agent may see it. A list means only the named
  agents. Nothing changes for existing nodes.
- **`EntityMemory.forAgent(agentId)`** returns the same service bound to one agent. The skill execution layer gives each
  tool call this bound copy when it has an agent id, so every agent-facing graph read and write is checked without the tool
  doing anything. A call with no agent id (scheduler, approvals) sees only nodes with no audience list.
- **What the bound copy hides.** A node the agent may not see is absent from search, lookups by name or id, aliases, the
  facts of an entity, and queries for relationships. An edge with a hidden node at either end is hidden too. A write that
  would resolve to a hidden node (storing a fact, linking, aliasing, updating, merging) is refused as if the entity did not
  exist, and creating an entity whose name is taken by a hidden node is refused with a plain message that does not name it.
- **Facts inherit.** A fact stored on a restricted entity gets the entity's audience. Setting an entity's audience
  (`setAudience`) applies the same list to the facts already hanging off it.
- **The calling agent is carried through the tool call** (`withGraphViewer`, an async context set by the skill execution
  layer around each handler). The graph store checks it on every read and write, so the validator, entity memory and
  entity context are covered without passing the agent through each of them. Search adds the filter in SQL, and only while
  some node is limited, so the plain search keeps its index.
- **Entity context** (the background about a contact) applies the same check: relationships and facts that lead to hidden
  nodes are left out, and asking for a hidden node by id finds nothing. Its cache is keyed by entity alone, so a call made
  for an agent neither reads nor fills it.
- **Internal work is unscoped:** the dream engine, decay, the contact mirror and the owner's own graph view in the
  console. The owner's merge refuses two nodes with different audiences.
- **Only the owner sets an audience**, from the console, by session. No agent can widen or clear one.

## Consequences

- Hiding is enforced where graph access is made, and every read path has a test with an allowed and a refused agent.
- A refused write can surprise an agent that tries to record something under a name a hidden node already holds. It gets a
  clear error, not the node.
- Agent calls no longer use the entity-context cache, so each does its own queries.
- An edge can still be deleted or changed by its id. Ids are only learned from edge lists, which hide limited edges.
- Internal code that reads `kg_nodes` directly is not filtered. New code that hands graph data to an agent must go through
  the bound copy or the filtered queries, and the tests list the paths that do.
- Sensitivity stays what it was: an export control. It is not an access control, and this ADR does not make it one.
