// graph-mirror.ts — copies project membership into the knowledge graph (ADR-103).
//
// `project_contacts` is the record. This makes the graph match it: one `project` node per project that has
// contacts, and one edge from each contact's node to it. It only ever removes edges it wrote itself, so a
// relationship learned from a conversation is left alone.

import type { Pool } from 'pg';
import type { Logger } from '../logger.js';
import type { ContactService } from '../contacts/contact-service.js';
import type { EntityMemory } from '../memory/entity-memory.js';
import type { EdgeType } from '../memory/types.js';
import type { ContactRole } from './repo.js';

const SOURCE = 'project-contacts';
const MARK = 'project_contacts';

const EDGE_FOR_ROLE: Partial<Record<ContactRole, EdgeType>> = { team: 'works_on', advisor: 'advises', investor: 'invested_in' };

interface Wanted { person: string; project: string; type: EdgeType; role: ContactRole | null }
const keyOf = (e: { person: string; project: string; type: string; role: string | null }) => `${e.person}|${e.project}|${e.type}|${e.role ?? ''}`;

export class ProjectGraphMirror {
  private running: Promise<void> | undefined;
  private again = false;

  constructor(
    private readonly pool: Pool,
    private readonly memory: Pick<EntityMemory, 'createEntity' | 'getEntity' | 'updateNode' | 'upsertEdge' | 'deleteEdge'>,
    private readonly contacts: Pick<ContactService, 'ensureKgNode'>,
    private readonly logger: Logger,
  ) {}

  /** Syncs in the background. Requests made while one is running are folded into one more run. */
  request(): void {
    if (this.running) { this.again = true; return; }
    this.running = (async () => {
      do {
        this.again = false;
        try { await this.sync(); }
        catch (err) { this.logger.error({ err }, 'project contacts: could not update the knowledge graph'); }
      } while (this.again);
      this.running = undefined;
    })();
  }

  async idle(): Promise<void> { await this.running; }

  async sync(): Promise<void> {
    const { rows: links } = await this.pool.query<{ project_id: string; contact_id: string; role: ContactRole | null; kg_node_id: string | null }>(
      `SELECT l.project_id, l.contact_id, l.role, c.kg_node_id
       FROM project_contacts l JOIN contacts c ON c.id = l.contact_id`);
    const projects = await this.projectNodes([...new Set(links.map(l => l.project_id))]);

    const wanted = new Map<string, Wanted>();
    for (const link of links) {
      const project = projects.get(link.project_id);
      if (!project) continue;
      const person = link.kg_node_id ?? await this.contacts.ensureKgNode(link.contact_id, SOURCE);
      if (!person) continue;
      const edge: Wanted = { person, project, type: (link.role && EDGE_FOR_ROLE[link.role]) || 'relates_to', role: link.role };
      wanted.set(keyOf(edge), edge);
    }

    const { rows: written } = await this.pool.query<{ id: string; person: string; project: string; type: string; role: string | null }>(
      `SELECT id, source_node_id AS person, target_node_id AS project, type, properties->>'role' AS role
       FROM kg_edges WHERE properties->>'mirror' = $1 AND archived_at IS NULL`, [MARK]);
    const present = new Set<string>();
    // Removals go first: a changed role can reuse the same pair and edge type.
    for (const edge of written) {
      if (wanted.has(keyOf(edge))) present.add(keyOf(edge));
      else await this.memory.deleteEdge(edge.id);
    }
    for (const [key, edge] of wanted) {
      if (present.has(key)) continue;
      try {
        await this.memory.upsertEdge(
          edge.person, edge.project, edge.type, { mirror: MARK, ...(edge.role ? { role: edge.role } : {}) }, SOURCE, 1, 'permanent');
      } catch (err) {
        this.logger.error({ err, ...edge }, 'project contacts: could not link a contact in the knowledge graph');
      }
    }
  }

  /** The graph node for each project, made or renamed as needed. */
  private async projectNodes(ids: string[]): Promise<Map<string, string>> {
    const nodes = new Map<string, string>();
    if (ids.length === 0) return nodes;
    const { rows } = await this.pool.query<{ id: string; name: string; parent: string | null; kg_node_id: string | null }>(
      `SELECT v.id, v.name, p.name AS parent, v.kg_node_id
       FROM venture_nodes v LEFT JOIN venture_nodes p ON p.id = v.parent_id
       WHERE v.id = ANY($1::uuid[]) ORDER BY v.created_at, v.id`, [ids]);
    for (const row of rows) {
      // Two projects may share a name under different parents; the graph keys a label to one node.
      const qualified = `${row.name} (${row.parent ?? row.id.slice(0, 8)})`;
      const current = row.kg_node_id ? await this.memory.getEntity(row.kg_node_id) : undefined;
      if (current) {
        if (current.label !== row.name && current.label !== qualified) {
          try { await this.memory.updateNode(current.id, { label: row.name }); }
          catch (err) { this.logger.warn({ err, projectId: row.id }, 'project contacts: kept the graph node\'s old name'); }
        }
        nodes.set(row.id, current.id);
        continue;
      }
      let node = await this.projectEntity(row.name);
      const { rowCount: taken } = await this.pool.query('SELECT 1 FROM venture_nodes WHERE kg_node_id = $1 AND id <> $2', [node, row.id]);
      if (taken) node = await this.projectEntity(qualified);
      await this.pool.query('UPDATE venture_nodes SET kg_node_id = $2 WHERE id = $1', [row.id, node]);
      nodes.set(row.id, node);
    }
    return nodes;
  }

  /** An existing `project` node of that name is taken over, with what Curia already knows about it. */
  private async projectEntity(label: string): Promise<string> {
    const { entity } = await this.memory.createEntity({
      type: 'project', label, properties: {}, source: SOURCE, confidence: 1, decayClass: 'permanent',
    });
    return entity.id;
  }
}
