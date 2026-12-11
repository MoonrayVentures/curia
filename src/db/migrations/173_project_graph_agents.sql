-- Up Migration
-- Which agents may see a project's node in the knowledge graph (ADR-109). The owner changes it per project; a new
-- project starts with the Project Manager only. The mirror copies it onto the node's `audience` (ADR-107).
ALTER TABLE venture_nodes ADD COLUMN graph_agents TEXT[] NOT NULL DEFAULT ARRAY['project-manager'];

-- Down Migration
ALTER TABLE venture_nodes DROP COLUMN graph_agents;
