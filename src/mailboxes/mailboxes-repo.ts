// mailboxes-repo.ts — the mailbox registry and its links to projects (ADR-102, migration 166).
//
// All queries are parameterized. A mailbox row holds no secret: the grant lives in the vault under grantSecretKey.

import type { DbPool } from '../db/connection.js';
import { isSendMode, type SendMode } from './send-mode.js';

/** 'triage': Curia sorts and drafts for the owner. 'conversational': the coordinator answers the sender. */
export const INBOUND_HANDLINGS = ['triage', 'conversational'] as const;
export type InboundHandling = (typeof INBOUND_HANDLINGS)[number];

export type MailboxOwnerKind = 'principal' | 'agent';

export interface MailboxRow {
  id: string;
  name: string;
  /** Null until known. */
  address: string | null;
  provider: string;
  ownerKind: MailboxOwnerKind;
  grantSecretKey: string;
  canRead: boolean;
  canTriage: boolean;
  canDraft: boolean;
  canSend: boolean;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectMailboxRow {
  projectId: string;
  mailboxId: string;
  isDefault: boolean;
  inboundHandling: InboundHandling;
  /** The mailbox replies and new mail go out from; null = the linked mailbox itself. */
  replyFromMailboxId: string | null;
  /** What the project may do from the sending mailbox (replyFromMailboxId, else mailboxId). */
  sendMode: SendMode;
  routingHints: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

/** A refusal the caller can show: bad input, or a rule of the model (a principal mailbox cannot send). */
export class MailboxError extends Error {
  constructor(public readonly code: 'invalid' | 'not_found' | 'conflict', message: string) {
    super(message);
    this.name = 'MailboxError';
  }
}

export interface CreateMailboxInput {
  name: string;
  address?: string | null;
  ownerKind: MailboxOwnerKind;
  grantSecretKey: string;
  provider?: string;
  canRead?: boolean;
  canTriage?: boolean;
  canDraft?: boolean;
  canSend?: boolean;
  enabled?: boolean;
}

export type UpdateMailboxInput = Partial<Pick<MailboxRow, 'address' | 'grantSecretKey' | 'canRead' | 'canTriage' | 'canDraft' | 'canSend' | 'enabled'>>;

interface DbMailbox {
  id: string;
  name: string;
  address: string | null;
  provider: string;
  owner_kind: MailboxOwnerKind;
  grant_secret_key: string;
  can_read: boolean;
  can_triage: boolean;
  can_draft: boolean;
  can_send: boolean;
  enabled: boolean;
  created_at: Date;
  updated_at: Date;
}

interface DbProjectMailbox {
  project_id: string;
  mailbox_id: string;
  is_default: boolean;
  inbound_handling: string;
  reply_from_mailbox_id: string | null;
  send_mode: string;
  routing_hints: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}

const MAILBOX_COLS =
  'id, name, address, provider, owner_kind, grant_secret_key, can_read, can_triage, can_draft, can_send, enabled, created_at, updated_at';
const LINK_COLS =
  'project_id, mailbox_id, is_default, inbound_handling, reply_from_mailbox_id, send_mode, routing_hints, created_at, updated_at';

const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

function mapMailbox(r: DbMailbox): MailboxRow {
  return {
    id: r.id,
    name: r.name,
    address: r.address,
    provider: r.provider,
    ownerKind: r.owner_kind,
    grantSecretKey: r.grant_secret_key,
    canRead: r.can_read,
    canTriage: r.can_triage,
    canDraft: r.can_draft,
    canSend: r.can_send,
    enabled: r.enabled,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** How a mailbox is named in a message: its address when known, else its name. */
function describe(mailbox: MailboxRow): string {
  return mailbox.address ?? mailbox.name;
}

function isInboundHandling(value: unknown): value is InboundHandling {
  return typeof value === 'string' && (INBOUND_HANDLINGS as readonly string[]).includes(value);
}

function mapLink(r: DbProjectMailbox): ProjectMailboxRow {
  // The CHECK constraint on send_mode guarantees one of the three values; a surprise here is a corrupted row.
  if (!isSendMode(r.send_mode)) throw new Error(`project_mailboxes.send_mode has an unknown value: ${r.send_mode}`);
  if (!isInboundHandling(r.inbound_handling)) throw new Error(`project_mailboxes.inbound_handling has an unknown value: ${r.inbound_handling}`);
  return {
    projectId: r.project_id,
    mailboxId: r.mailbox_id,
    isDefault: r.is_default,
    inboundHandling: r.inbound_handling,
    replyFromMailboxId: r.reply_from_mailbox_id,
    sendMode: r.send_mode,
    routingHints: r.routing_hints,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** Checks the rules of the model before the database does, so the caller gets a message instead of a constraint name. */
function checkCapabilities(ownerKind: MailboxOwnerKind, canDraft: boolean, canSend: boolean): void {
  if (canSend && ownerKind !== 'agent') {
    throw new MailboxError('invalid', 'A principal mailbox cannot be made sendable: only a mailbox Curia owns can send.');
  }
  if (canSend && !canDraft) {
    throw new MailboxError('invalid', 'A mailbox that sends must also be able to draft.');
  }
}

export class MailboxesRepo {
  constructor(private readonly pool: DbPool) {}

  async list(): Promise<MailboxRow[]> {
    const { rows } = await this.pool.query<DbMailbox>(`SELECT ${MAILBOX_COLS} FROM mailboxes ORDER BY name ASC`);
    return rows.map(mapMailbox);
  }

  async get(id: string): Promise<MailboxRow | null> {
    const { rows } = await this.pool.query<DbMailbox>(`SELECT ${MAILBOX_COLS} FROM mailboxes WHERE id = $1`, [id]);
    return rows[0] ? mapMailbox(rows[0]) : null;
  }

  async getByName(name: string): Promise<MailboxRow | null> {
    const { rows } = await this.pool.query<DbMailbox>(`SELECT ${MAILBOX_COLS} FROM mailboxes WHERE name = $1`, [name]);
    return rows[0] ? mapMailbox(rows[0]) : null;
  }

  async create(input: CreateMailboxInput): Promise<MailboxRow> {
    if (!NAME_PATTERN.test(input.name)) {
      throw new MailboxError('invalid', 'A mailbox name uses lowercase letters, digits, "-" and "_", and starts with a letter or digit.');
    }
    const canDraft = input.canDraft ?? true;
    const canSend = input.canSend ?? false;
    checkCapabilities(input.ownerKind, canDraft, canSend);
    try {
      const { rows } = await this.pool.query<DbMailbox>(
        `INSERT INTO mailboxes (name, address, provider, owner_kind, grant_secret_key, can_read, can_triage, can_draft, can_send, enabled)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING ${MAILBOX_COLS}`,
        [
          input.name,
          input.address?.trim() || null,
          input.provider ?? 'nylas',
          input.ownerKind,
          input.grantSecretKey,
          input.canRead ?? true,
          input.canTriage ?? true,
          canDraft,
          canSend,
          input.enabled ?? true,
        ],
      );
      return mapMailbox(rows[0]!); // INSERT ... RETURNING always returns the new row
    } catch (err) {
      if (isUniqueViolation(err)) throw new MailboxError('conflict', 'A mailbox with that name or address already exists.');
      throw err;
    }
  }

  async update(id: string, patch: UpdateMailboxInput): Promise<MailboxRow> {
    const current = await this.get(id);
    if (!current) throw new MailboxError('not_found', 'No such mailbox.');
    const next = { ...current, ...definedOnly(patch) };
    checkCapabilities(next.ownerKind, next.canDraft, next.canSend);
    try {
      const { rows } = await this.pool.query<DbMailbox>(
        `UPDATE mailboxes
            SET address = $2, grant_secret_key = $3, can_read = $4, can_triage = $5, can_draft = $6, can_send = $7,
                enabled = $8, updated_at = now()
          WHERE id = $1
          RETURNING ${MAILBOX_COLS}`,
        [id, next.address?.trim() || null, next.grantSecretKey, next.canRead, next.canTriage, next.canDraft, next.canSend, next.enabled],
      );
      const row = rows[0];
      if (!row) throw new MailboxError('not_found', 'No such mailbox.');
      if (!row.can_send) await this.capLinksToDraftOnly(id);
      return mapMailbox(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw new MailboxError('conflict', 'A mailbox with that address already exists.');
      throw err;
    }
  }

  /**
   * A mailbox that can no longer send leaves no link that relies on it asking for more than a draft, or leaving the
   * coordinator to answer. A link relies on it when it is the sender: named as reply-from, or the linked mailbox with
   * no reply-from.
   */
  private async capLinksToDraftOnly(mailboxId: string): Promise<void> {
    await this.pool.query(
      `UPDATE project_mailboxes
          SET send_mode = 'draft_only',
              inbound_handling = CASE WHEN mailbox_id = $1 THEN 'triage' ELSE inbound_handling END,
              updated_at = now()
        WHERE (reply_from_mailbox_id = $1 OR (mailbox_id = $1 AND reply_from_mailbox_id IS NULL))
          AND (send_mode <> 'draft_only' OR (mailbox_id = $1 AND inbound_handling <> 'triage'))`,
      [mailboxId],
    );
  }

  /** Deleting a mailbox drops its links; links that sent through it fall back to their own mailbox, as draft-only. */
  async delete(id: string): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE project_mailboxes SET send_mode = 'draft_only', reply_from_mailbox_id = NULL, updated_at = now() WHERE reply_from_mailbox_id = $1`,
        [id],
      );
      const { rowCount } = await client.query('DELETE FROM mailboxes WHERE id = $1', [id]);
      await client.query('COMMIT');
      return (rowCount ?? 0) > 0;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  // ── Links to projects ────────────────────────────────────────────────────────────────────────────

  async linksForProject(projectId: string): Promise<ProjectMailboxRow[]> {
    const { rows } = await this.pool.query<DbProjectMailbox>(
      `SELECT ${LINK_COLS} FROM project_mailboxes WHERE project_id = $1 ORDER BY created_at ASC`,
      [projectId],
    );
    return rows.map(mapLink);
  }

  /** The projects a mailbox serves: the candidates when mail arrives in it (ADR-102). */
  async linksForMailbox(mailboxId: string): Promise<ProjectMailboxRow[]> {
    const { rows } = await this.pool.query<DbProjectMailbox>(
      `SELECT ${LINK_COLS} FROM project_mailboxes WHERE mailbox_id = $1 ORDER BY created_at ASC`,
      [mailboxId],
    );
    return rows.map(mapLink);
  }

  /**
   * Mailboxes worth triaging: enabled and triage allowed. A mailbox no project claims is still triaged, its mail
   * going to the unassigned bucket (ADR-102); one whose every project wants the coordinator to answer is not.
   */
  async triageMailboxes(): Promise<MailboxRow[]> {
    const { rows } = await this.pool.query<DbMailbox>(
      `SELECT ${MAILBOX_COLS} FROM mailboxes m
        WHERE m.enabled AND m.can_triage
          AND (NOT EXISTS (SELECT 1 FROM project_mailboxes l WHERE l.mailbox_id = m.id)
               OR EXISTS (SELECT 1 FROM project_mailboxes l WHERE l.mailbox_id = m.id AND l.inbound_handling = 'triage'))
        ORDER BY m.name ASC`,
    );
    return rows.map(mapMailbox);
  }

  /**
   * Links a mailbox to a project. The mode starts at draft_only unless one is given, and is refused when the sending
   * mailbox (the reply-from mailbox, else this one) cannot send. Inbound handling starts at 'triage'. Linking twice
   * changes nothing and returns the existing link.
   */
  async link(
    projectId: string,
    mailboxId: string,
    options: { sendMode?: SendMode; isDefault?: boolean; inboundHandling?: InboundHandling; replyFromMailboxId?: string | null } = {},
  ): Promise<ProjectMailboxRow> {
    const mailbox = await this.get(mailboxId);
    if (!mailbox) throw new MailboxError('not_found', 'No such mailbox.');
    const sendMode = options.sendMode ?? 'draft_only';
    const inboundHandling = options.inboundHandling ?? 'triage';
    const sender = await this.resolveSender(mailbox, options.replyFromMailboxId ?? null);
    this.checkLinkMode(sender, sendMode);
    this.checkInboundHandling(mailbox, inboundHandling);
    try {
      await this.pool.query(
        `INSERT INTO project_mailboxes (project_id, mailbox_id, send_mode, inbound_handling, reply_from_mailbox_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (project_id, mailbox_id) DO NOTHING`,
        [projectId, mailboxId, sendMode, inboundHandling, sender.id === mailbox.id ? null : sender.id],
      );
    } catch (err) {
      if (isForeignKeyViolation(err)) throw new MailboxError('not_found', 'No such project.');
      throw err;
    }
    if (options.isDefault) await this.setDefault(projectId, mailboxId);
    const { rows } = await this.pool.query<DbProjectMailbox>(
      `SELECT ${LINK_COLS} FROM project_mailboxes WHERE project_id = $1 AND mailbox_id = $2`,
      [projectId, mailboxId],
    );
    return mapLink(rows[0]!); // inserted or already present just above
  }

  async unlink(projectId: string, mailboxId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query('DELETE FROM project_mailboxes WHERE project_id = $1 AND mailbox_id = $2', [
      projectId,
      mailboxId,
    ]);
    return (rowCount ?? 0) > 0;
  }

  async setSendMode(projectId: string, mailboxId: string, sendMode: SendMode): Promise<ProjectMailboxRow> {
    const { mailbox, link } = await this.getLink(projectId, mailboxId);
    const sender = await this.resolveSender(mailbox, link.replyFromMailboxId);
    this.checkLinkMode(sender, sendMode);
    const { rows } = await this.pool.query<DbProjectMailbox>(
      `UPDATE project_mailboxes SET send_mode = $3, updated_at = now() WHERE project_id = $1 AND mailbox_id = $2 RETURNING ${LINK_COLS}`,
      [projectId, mailboxId, sendMode],
    );
    if (!rows[0]) throw new MailboxError('not_found', 'That mailbox is not linked to that project.');
    return mapLink(rows[0]);
  }

  /** Makes this project the mailbox's default, and no other. */
  async setDefault(projectId: string, mailboxId: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE project_mailboxes SET is_default = false, updated_at = now() WHERE mailbox_id = $1 AND is_default', [mailboxId]);
      const { rowCount } = await client.query(
        'UPDATE project_mailboxes SET is_default = true, updated_at = now() WHERE project_id = $1 AND mailbox_id = $2',
        [projectId, mailboxId],
      );
      if ((rowCount ?? 0) === 0) throw new MailboxError('not_found', 'That mailbox is not linked to that project.');
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** This project stops being the mailbox's default; the mailbox then has none. */
  async clearDefault(projectId: string, mailboxId: string): Promise<void> {
    await this.pool.query(
      'UPDATE project_mailboxes SET is_default = false, updated_at = now() WHERE project_id = $1 AND mailbox_id = $2',
      [projectId, mailboxId],
    );
  }

  async setRoutingHints(projectId: string, mailboxId: string, hints: Record<string, unknown>): Promise<ProjectMailboxRow> {
    const { rows } = await this.pool.query<DbProjectMailbox>(
      `UPDATE project_mailboxes SET routing_hints = $3::jsonb, updated_at = now() WHERE project_id = $1 AND mailbox_id = $2 RETURNING ${LINK_COLS}`,
      [projectId, mailboxId, JSON.stringify(hints)],
    );
    if (!rows[0]) throw new MailboxError('not_found', 'That mailbox is not linked to that project.');
    return mapLink(rows[0]);
  }

  /**
   * Names the mailbox this link's mail goes out from. Null = the link's own mailbox. The sender must be able to send,
   * unless the project only drafts; that is checked against the mode by checkLinkMode.
   */
  async setReplyFrom(projectId: string, mailboxId: string, replyFromMailboxId: string | null): Promise<ProjectMailboxRow> {
    const { mailbox, link } = await this.getLink(projectId, mailboxId);
    const sender = await this.resolveSender(mailbox, replyFromMailboxId);
    // Moving to a sender that cannot send lowers the mode instead of refusing: the owner asked for a draft-only sender.
    const sendMode = sender.canSend ? link.sendMode : 'draft_only';
    const handling = replyFromMailboxId === null && !mailbox.canSend ? 'triage' : link.inboundHandling;
    const { rows } = await this.pool.query<DbProjectMailbox>(
      `UPDATE project_mailboxes SET reply_from_mailbox_id = $3, send_mode = $4, inbound_handling = $5, updated_at = now()
        WHERE project_id = $1 AND mailbox_id = $2 RETURNING ${LINK_COLS}`,
      [projectId, mailboxId, sender.id === mailbox.id ? null : sender.id, sendMode, handling],
    );
    return mapLink(rows[0]!); // the link was read just above
  }

  /** Who answers mail this project receives in the mailbox. 'conversational' needs a mailbox that can send. */
  async setInboundHandling(projectId: string, mailboxId: string, handling: InboundHandling): Promise<ProjectMailboxRow> {
    const { mailbox } = await this.getLink(projectId, mailboxId);
    this.checkInboundHandling(mailbox, handling);
    const { rows } = await this.pool.query<DbProjectMailbox>(
      `UPDATE project_mailboxes SET inbound_handling = $3, updated_at = now() WHERE project_id = $1 AND mailbox_id = $2 RETURNING ${LINK_COLS}`,
      [projectId, mailboxId, handling],
    );
    return mapLink(rows[0]!); // the link was read just above
  }

  private async getLink(projectId: string, mailboxId: string): Promise<{ mailbox: MailboxRow; link: ProjectMailboxRow }> {
    const mailbox = await this.get(mailboxId);
    if (!mailbox) throw new MailboxError('not_found', 'No such mailbox.');
    const { rows } = await this.pool.query<DbProjectMailbox>(
      `SELECT ${LINK_COLS} FROM project_mailboxes WHERE project_id = $1 AND mailbox_id = $2`,
      [projectId, mailboxId],
    );
    if (!rows[0]) throw new MailboxError('not_found', 'That mailbox is not linked to that project.');
    return { mailbox, link: mapLink(rows[0]) };
  }

  /** The mailbox mail goes out from: the named reply-from mailbox, or the linked mailbox itself. */
  private async resolveSender(mailbox: MailboxRow, replyFromMailboxId: string | null): Promise<MailboxRow> {
    if (replyFromMailboxId === null || replyFromMailboxId === mailbox.id) return mailbox;
    const sender = await this.get(replyFromMailboxId);
    if (!sender) throw new MailboxError('not_found', 'No such reply-from mailbox.');
    if (!sender.canSend) throw new MailboxError('invalid', `${describe(sender)} cannot send, so it cannot be the reply-from mailbox.`);
    return sender;
  }

  private checkLinkMode(sender: MailboxRow, sendMode: SendMode): void {
    if (sendMode !== 'draft_only' && !sender.canSend) {
      throw new MailboxError('invalid', `${describe(sender)} cannot send, so a project can only draft from it.`);
    }
  }

  private checkInboundHandling(mailbox: MailboxRow, handling: InboundHandling): void {
    if (handling === 'conversational' && !mailbox.canSend) {
      throw new MailboxError('invalid', `${describe(mailbox)} cannot send, so the coordinator cannot answer mail in it.`);
    }
  }
}

function definedOnly<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Partial<T>; // keys and values come from T
}

function pgCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined;
}
const isUniqueViolation = (err: unknown): boolean => pgCode(err) === '23505';
const isForeignKeyViolation = (err: unknown): boolean => pgCode(err) === '23503';
