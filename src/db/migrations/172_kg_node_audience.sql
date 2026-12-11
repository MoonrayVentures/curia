-- 172_kg_node_audience.sql
--
-- A knowledge graph node can be limited to named agents (ADR-107). NULL, which every node has today, means any agent may
-- see it; a list means only those agents. Enforced where an agent's graph access is made, not in each tool.

-- Up Migration

ALTER TABLE kg_nodes ADD COLUMN audience TEXT[] NULL;

-- Searches skip the filter while no node is limited, so this lets that check cost nothing.
CREATE INDEX idx_kg_nodes_audience ON kg_nodes ((true)) WHERE audience IS NOT NULL;

-- Down Migration

DROP INDEX idx_kg_nodes_audience;
ALTER TABLE kg_nodes DROP COLUMN audience;
