// mail-reader.ts — the new mail of one mailbox, for to-do suggestions (ADR-106). Read-only: GET requests only.
//
// Errors carry the HTTP status only, never a response body.

import { htmlToText } from '../channels/email/html-to-text.js';

const PAGE_LIMIT = 20;
/** 400 messages since the last read is far past a normal quarter hour. */
const MAX_PAGES = 20;
const SKIPPED_FOLDERS = new Set(['SENT', 'DRAFT', 'DRAFTS', 'SPAM', 'JUNK', 'JUNK EMAIL', 'TRASH', 'SENT ITEMS', 'DELETED ITEMS']);

export interface IncomingMail {
  id: string;
  fromAddress: string;
  fromName: string;
  subject: string;
  text: string;
  receivedAt: Date;
  headers: Array<{ name: string; value: string }>;
}

export class MailReadError extends Error {
  constructor(public readonly status: number) {
    super(`Nylas messages request failed with status ${status}`);
    this.name = 'MailReadError';
  }
}

interface NylasMessage {
  id: string;
  from?: Array<{ name?: string; email?: string }>;
  subject?: string;
  body?: string;
  snippet?: string;
  date?: number;
  folders?: string[];
  headers?: Array<{ name: string; value: string }>;
}

/** How to reach one mailbox. Phone mailboxes and the assistant's can sit on different Nylas keys and regions. */
export interface MailAccess { apiKey: string; apiUri: string; grantId: string }

export class SuggestionMailReader {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  /** Mail received after `after`, oldest first. Sent, draft, spam and trashed mail is left out. */
  async since(access: MailAccess, after: Date): Promise<IncomingMail[]> {
    const base = `${access.apiUri.replace(/\/$/, '')}/v3/grants/${encodeURIComponent(access.grantId)}`;
    const get = <T>(url: string): Promise<T> => this.get<T>(url, access.apiKey);
    const folders = await get<{ data?: Array<{ id: string; name?: string }> }>(`${base}/folders`);
    const folderName = new Map((folders.data ?? []).map(f => [f.id, f.name ?? f.id] as const));

    const mail: IncomingMail[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query = new URLSearchParams({
        limit: String(PAGE_LIMIT),
        received_after: String(Math.floor(after.getTime() / 1000)),
        fields: 'include_headers',
      });
      if (cursor) query.set('page_token', cursor);
      const json = await get<{ data?: NylasMessage[]; next_cursor?: string }>(`${base}/messages?${query}`);
      for (const m of json.data ?? []) {
        const skipped = (m.folders ?? []).some(id => SKIPPED_FOLDERS.has((folderName.get(id) ?? id).toUpperCase()));
        const from = m.from?.[0];
        if (skipped || !from?.email) continue;
        mail.push({
          id: m.id,
          fromAddress: from.email,
          fromName: from.name ?? '',
          subject: m.subject ?? '',
          text: (m.body ? htmlToText(m.body) : '').trim() || (m.snippet ?? '').trim(),
          receivedAt: new Date((m.date ?? 0) * 1000),
          headers: m.headers ?? [],
        });
      }
      cursor = json.next_cursor;
      if (!cursor) break;
    }
    return mail.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
  }

  private async get<T>(url: string, apiKey: string): Promise<T> {
    const res = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' } });
    if (!res.ok) throw new MailReadError(res.status);
    return (await res.json()) as T;
  }
}
