# ADR-109: Every project is in the knowledge graph, and the owner chooses which agents can see it

Date: 2026-12-11
Status: Accepted (extends ADR-103; uses ADR-107)

## Context

ADR-103 put a `project` node in the graph for projects that have contacts, named only, and every agent that can read the
graph could see it. The owner wants all projects in the graph, with their place in the tree and a purpose line, and wants
to decide for each project which agents may connect to it. Until ADR-107 nothing could hide a node from an agent.

## Decision

- **Every live project** has a `project` node, kept in step by the mirror: its name, a `belongs_to` edge to its parent, and
  the purpose line from its current vision (the core focus purpose, up to 300 characters). The vision text is not copied
  in. Archived projects are left as they were.
- **Who can see it** is a per-project list, `venture_nodes.graph_agents`, set by the owner on the project's **Agent access**
  tab (owner session only). The mirror copies it onto the node's `audience` (ADR-107), so the store enforces it.
- **The default is the Project Manager only.** A project's node, the edges to it, and the facts hanging off it are
  invisible to every other agent until the owner ticks them. An empty list means no agent.
- Only agents that can read the graph are offered (enabled, and pinning `memory` or `memory-query`). The server refuses
  any other name.
- The Project Manager now pins **`memory-query`** (read only), so that "the Project Manager only" means something.
- The mirror runs at start-up and after a project is made, renamed, moved, put away or restored, a vision is adopted, or a
  list changes. Existing project nodes made under ADR-103 are limited on the first run.

## Consequences

- Agents that could see project nodes and who is on each project (contacts, calendar, the coordinator and the rest) no
  longer can, until the owner allows them. This is the intended effect, and the owner may need to tick the agents they
  want working with projects.
- The contact-to-project edges follow the node: an agent that is not allowed sees the contact but not the edge.
- A project's name is still readable by agents through other routes that are not the graph (for example the Projects
  tools of the Project Manager). This controls the graph only.
- The list is applied by the mirror, so a change takes effect within a moment, not in the same instant.
