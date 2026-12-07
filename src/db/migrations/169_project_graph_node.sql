-- Up Migration
-- The knowledge graph node that mirrors a project (ADR-103). No foreign key: the graph is the copy, and the
-- mirror checks the node is still live and makes a new one when a graph merge or cleanup has taken it.
ALTER TABLE venture_nodes ADD COLUMN kg_node_id uuid;

-- Down Migration
ALTER TABLE venture_nodes DROP COLUMN kg_node_id;
