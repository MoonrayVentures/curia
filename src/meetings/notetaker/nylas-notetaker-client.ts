// The Nylas v3 Notetaker API (standalone notetakers). A bot joins a Meet, Zoom or Teams call and
// leaves behind a transcript, a summary and action items.

const DEFAULT_API_URI = 'https://api.us.nylas.com';
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_MEDIA_BYTES = 8 * 1024 * 1024;

export class NotetakerApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(`Nylas notetaker request failed (${status}): ${message}`);
    this.name = 'NotetakerApiError';
  }
}

export interface InviteNotetakerInput {
  meetingLink: string;
  /** Unix seconds. Omit to join straight away. */
  joinTime?: number;
  name: string;
  /** Posted in the meeting chat when the bot joins. */
  joinMessage: string;
}

export interface TranscriptLine {
  speaker: string | null;
  text: string;
}

export interface NotetakerNotes {
  summary: string;
  actionItems: string[];
  transcript: TranscriptLine[];
}

export interface NotetakerClient {
  invite(input: InviteNotetakerInput): Promise<string>;
  cancel(notetakerId: string): Promise<void>;
  state(notetakerId: string): Promise<string>;
  /** Null while Nylas is still preparing the files. */
  notes(notetakerId: string): Promise<NotetakerNotes | null>;
}

type FetchLike = typeof fetch;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // The file formats are Nylas's to change. Text that is not JSON is still the content.
    return text;
  }
}

export function parseSummary(text: string): string {
  const value = parseJson(text);
  return (typeof value === 'string' ? value : text).trim();
}

export function parseActionItems(text: string): string[] {
  const value = parseJson(text);
  const items = Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [String(value)];
  return items.map((item) => item.trim()).filter((item) => item !== '');
}

export function parseTranscript(text: string): TranscriptLine[] {
  const value = parseJson(text);
  const body = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['transcript'] : value;
  if (typeof body === 'string') return body.trim() === '' ? [] : [{ speaker: null, text: body.trim() }];
  if (!Array.isArray(body)) return [];
  const lines: TranscriptLine[] = [];
  for (const entry of body) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { speaker, text: spoken } = entry as Record<string, unknown>;
    if (typeof spoken !== 'string' || spoken.trim() === '') continue;
    lines.push({ speaker: typeof speaker === 'string' ? speaker : null, text: spoken.trim() });
  }
  return lines;
}

export class NylasNotetakerClient implements NotetakerClient {
  constructor(
    private readonly apiKey: string,
    private readonly apiUri: string = DEFAULT_API_URI,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async invite(input: InviteNotetakerInput): Promise<string> {
    const body = await this.request('POST', '', {
      meeting_link: input.meetingLink,
      ...(input.joinTime === undefined ? {} : { join_time: input.joinTime }),
      notetaker_settings: {
        name: input.name,
        // Notes need the sound only.
        recording_type: 'audio',
        transcription: true,
        summary: true,
        action_items: true,
        messages: { on_join: [{ type: 'text', content: input.joinMessage, send_after_ms: 2000 }] },
      },
    });
    const id = body['id'];
    if (typeof id !== 'string' || id === '') throw new NotetakerApiError(502, 'no notetaker id in the response');
    return id;
  }

  async cancel(notetakerId: string): Promise<void> {
    try {
      await this.request('DELETE', `/${encodeURIComponent(notetakerId)}/cancel`);
    } catch (err) {
      // 404: already cancelled, or it has joined and there is nothing left to cancel.
      if (!(err instanceof NotetakerApiError && err.status === 404)) throw err;
    }
  }

  async state(notetakerId: string): Promise<string> {
    const body = await this.request('GET', `/${encodeURIComponent(notetakerId)}`);
    return typeof body['state'] === 'string' ? body['state'] : 'unknown';
  }

  async notes(notetakerId: string): Promise<NotetakerNotes | null> {
    let media: Record<string, unknown>;
    try {
      media = await this.request('GET', `/${encodeURIComponent(notetakerId)}/media`);
    } catch (err) {
      if (err instanceof NotetakerApiError && err.status === 404) return null;
      throw err;
    }
    const [summary, actionItems, transcript] = await Promise.all(
      ['summary', 'action_items', 'transcript'].map((kind) => this.download(media[kind])),
    );
    return {
      summary: summary ? parseSummary(summary) : '',
      actionItems: actionItems ? parseActionItems(actionItems) : [],
      transcript: transcript ? parseTranscript(transcript) : [],
    };
  }

  /** The text of one media file, or null when Nylas did not produce it. */
  private async download(entry: unknown): Promise<string | null> {
    const url = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>)['url'] : undefined;
    if (typeof url !== 'string' || !url.startsWith('https://')) return null;
    // The URL is its own credential. The API key must not travel to the storage host.
    const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new NotetakerApiError(response.status, 'could not download a meeting file');
    const text = await response.text();
    return text.length > MAX_MEDIA_BYTES ? text.slice(0, MAX_MEDIA_BYTES) : text;
  }

  private async request(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(`${this.apiUri}/v3/notetakers${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    const parsed = text === '' ? {} : parseJson(text);
    const record = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
    if (!response.ok) {
      const error = record['error'];
      const message = typeof error === 'object' && error !== null ? (error as Record<string, unknown>)['message'] : undefined;
      throw new NotetakerApiError(response.status, typeof message === 'string' ? message : response.statusText);
    }
    const data = record['data'];
    return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : record;
  }
}
