// office.ts — text from Word, Excel and PowerPoint files (.docx, .xlsx, .pptx).
//
// These are zip archives of XML. Attachments are untrusted, so: only the parts named here are opened,
// their unpacked size is capped, and the XML is read by a linear tag walk (no XML parser, so no entity
// expansion or external references, and no backtracking on malformed input).

import { createRequire } from 'node:module';
import type { Readable } from 'node:stream';

const require = createRequire(import.meta.url);
// yauzl ships no types; these are the parts used here.
interface Entry { fileName: string; uncompressedSize: number }
interface ZipFile {
  readEntry(): void;
  on(event: 'entry', listener: (entry: Entry) => void): void;
  on(event: 'end', listener: () => void): void;
  on(event: 'error', listener: (err: Error) => void): void;
  openReadStream(entry: Entry, callback: (err: Error | null, stream?: Readable) => void): void;
}
const yauzl = require('yauzl') as {
  fromBuffer(buffer: Buffer, options: { lazyEntries: boolean }, callback: (err: Error | null, zip?: ZipFile) => void): void;
};

export type OfficeKind = 'docx' | 'xlsx' | 'pptx';

/** Kept under the execution layer's output limit, so the cut is ours and says what happened. */
export const MAX_OFFICE_CHARS = 150_000;
const MAX_PART_BYTES = 30 * 1024 * 1024;
const MAX_TOTAL_BYTES = 80 * 1024 * 1024;
const MAX_COLUMNS = 200;

const WANTED: Record<OfficeKind, RegExp> = {
  docx: /^word\/(document|footnotes)\.xml$/,
  xlsx: /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/,
  pptx: /^ppt\/(presentation\.xml|_rels\/presentation\.xml\.rels|slides\/[^/]+\.xml|slides\/_rels\/[^/]+\.rels|notesSlides\/[^/]+\.xml)$/,
};

export async function readOffice(buffer: Buffer, kind: OfficeKind): Promise<{ text: string; truncated: boolean }> {
  const parts = await unzip(buffer, WANTED[kind]);
  const text = (kind === 'docx' ? docx(parts) : kind === 'xlsx' ? xlsx(parts) : pptx(parts)).replace(/\n{3,}/g, '\n\n').trim();
  if (text.length <= MAX_OFFICE_CHARS) return { text, truncated: false };
  return { text: `${text.slice(0, MAX_OFFICE_CHARS)}\n[truncated: only the first ${MAX_OFFICE_CHARS} characters are shown]`, truncated: true };
}

function unzip(buffer: Buffer, wanted: RegExp): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (openError: Error | null, zip?: ZipFile) => {
      if (openError || !zip) { reject(openError ?? new Error('not a zip file')); return; }
      const parts = new Map<string, string>();
      let total = 0;
      zip.on('error', reject);
      zip.on('end', () => resolve(parts));
      zip.on('entry', (entry: Entry) => {
        if (!wanted.test(entry.fileName)) { zip.readEntry(); return; }
        // yauzl fails a stream that outgrows its declared size, so the declared size can be trusted as a bound.
        total += entry.uncompressedSize;
        if (entry.uncompressedSize > MAX_PART_BYTES || total > MAX_TOTAL_BYTES) { reject(new Error('file is too large once unpacked')); return; }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) { reject(streamError ?? new Error('unreadable entry')); return; }
          const chunks: Buffer[] = [];
          stream.on('error', reject);
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => { parts.set(entry.fileName, Buffer.concat(chunks).toString('utf-8')); zip.readEntry(); });
        });
      });
      zip.readEntry();
    });
  });
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string): string => s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, name: string) => {
  if (name[0] !== '#') return NAMED[name]!;
  const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});

interface Tag { name: string; open: boolean; close: boolean; attr: (key: string) => string | undefined }

/** Walks the XML once. Tag names lose their namespace prefix; attribute keys keep theirs. */
function walk(xml: string, onTag: (tag: Tag) => void, onText: (text: string) => void = () => {}): void {
  for (const [token] of xml.matchAll(/<[^<>]*>|[^<]+/g)) {
    if (token[0] !== '<') { onText(decode(token)); continue; }
    if (token[1] === '?' || token[1] === '!') continue;
    const closing = token[1] === '/';
    const raw = /^<\/?([^\s/>]+)/.exec(token)?.[1];
    if (!raw) continue;
    onTag({
      name: raw.slice(raw.indexOf(':') + 1),
      open: !closing,
      close: closing || token.endsWith('/>'),
      attr: key => {
        const found = new RegExp(`\\s${key}="([^"]*)"`).exec(token)?.[1];
        return found === undefined ? undefined : decode(found);
      },
    });
  }
}

/** The text of every `<t>` element, with line breaks at paragraph ends. Word and PowerPoint share this shape. */
function paragraphs(xml: string): string {
  let out = '';
  let inText = false;
  // Word repeats a text box under <mc:Fallback> for old readers.
  let fallback = 0;
  walk(xml, tag => {
    if (tag.name === 'Fallback') { fallback += (tag.open ? 1 : 0) - (tag.close ? 1 : 0); return; }
    if (fallback > 0) return;
    if (tag.name === 't') inText = tag.open && !tag.close;
    // A <tab> with attributes defines a tab stop; a bare one is a tab in the text.
    else if (tag.name === 'tab' && tag.close && tag.attr('w:val') === undefined) out += '\t';
    else if (tag.name === 'br' && tag.close) out += '\n';
    else if (!tag.close) return;
    else if (tag.name === 'p') out += '\n';
    else if (tag.name === 'tc') out = `${out.replace(/\n+$/, '')} | `;
    else if (tag.name === 'tr') out = `${out.replace(/ \| $/, '')}\n`;
  }, text => { if (inText && fallback === 0) out += text; });
  return out;
}

function docx(parts: Map<string, string>): string {
  const body = parts.get('word/document.xml');
  if (body === undefined) throw new Error('no document inside');
  const notes = paragraphs(parts.get('word/footnotes.xml') ?? '').trim();
  return notes ? `${paragraphs(body)}\n\nFootnotes:\n${notes}` : paragraphs(body);
}

/** Relationship id → target path, resolved against the folder of the part that owns the .rels file. */
function relationships(xml: string | undefined, folder: string): Map<string, { target: string; type: string }> {
  const found = new Map<string, { target: string; type: string }>();
  walk(xml ?? '', tag => {
    const id = tag.name === 'Relationship' ? tag.attr('Id') : undefined;
    const target = id ? tag.attr('Target') : undefined;
    if (!id || !target) return;
    const path: string[] = [];
    for (const step of (target.startsWith('/') ? target.slice(1) : `${folder}/${target}`).split('/')) {
      if (step === '..') path.pop(); else if (step !== '.') path.push(step);
    }
    found.set(id, { target: path.join('/'), type: tag.attr('Type') ?? '' });
  });
  return found;
}

function pptx(parts: Map<string, string>): string {
  const rels = relationships(parts.get('ppt/_rels/presentation.xml.rels'), 'ppt');
  const slides: string[] = [];
  // The presentation's own list gives the order shown; file numbers do not.
  walk(parts.get('ppt/presentation.xml') ?? '', tag => {
    const target = tag.name === 'sldId' && tag.open ? rels.get(tag.attr('r:id') ?? '')?.target : undefined;
    if (target) slides.push(target);
  });
  if (slides.length === 0) throw new Error('no slides inside');
  return slides.map((path, index) => {
    const own = relationships(parts.get(path.replace(/([^/]+)$/, '_rels/$1.rels')), 'ppt/slides');
    const notesPath = [...own.values()].find(r => r.type.endsWith('/notesSlide'))?.target;
    // The notes page also carries the slide number as text.
    const notes = paragraphs(parts.get(notesPath ?? '') ?? '').split('\n').filter(l => l.trim() && !/^\d+$/.test(l.trim())).join('\n');
    return `## Slide ${index + 1}\n${paragraphs(parts.get(path) ?? '').trim()}${notes ? `\nNotes: ${notes}` : ''}`;
  }).join('\n\n');
}

type NumberStyle = 'date' | 'percent' | 'plain';

/** How each cell style shows a number: dates are stored as day counts and percentages as fractions. */
function numberStyles(xml: string | undefined): NumberStyle[] {
  const custom = new Map<number, string>();
  const styles: NumberStyle[] = [];
  let inCellStyles = false;
  walk(xml ?? '', tag => {
    if (tag.name === 'numFmt' && tag.open) custom.set(Number(tag.attr('numFmtId')), tag.attr('formatCode') ?? '');
    if (tag.name === 'cellXfs') inCellStyles = tag.open && !tag.close;
    if (!inCellStyles || tag.name !== 'xf' || !tag.open) return;
    const id = Number(tag.attr('numFmtId') ?? 0);
    // Quoted words, escapes and [colour] blocks in a format code are not date letters.
    const code = (custom.get(id) ?? '').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
    if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47) || /[ymdhs]/i.test(code)) styles.push('date');
    else styles.push(id === 9 || id === 10 || code.includes('%') ? 'percent' : 'plain');
  });
  return styles;
}

function formatNumber(value: string, style: NumberStyle, date1904: boolean): string {
  const n = Number(value);
  if (value === '' || !Number.isFinite(n)) return value;
  const tidy = (x: number) => String(Number(x.toPrecision(12)));
  if (style === 'percent') return `${tidy(n * 100)}%`;
  if (style !== 'date') return tidy(n);
  const date = new Date(Math.round((n + (date1904 ? 1462 : 0) - 25569) * 86_400_000));
  if (Number.isNaN(date.getTime())) return value;
  const iso = date.toISOString();
  if (n < 1) return iso.slice(11, 16);
  return Number.isInteger(n) ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

const columnIndex = (ref: string): number =>
  [...(/^[A-Z]+/.exec(ref)?.[0] ?? '')].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
const csv = (value: string): string => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

function sharedStrings(xml: string | undefined): string[] {
  const strings: string[] = [];
  let current = '';
  let inText = false;
  let phonetic = false;
  walk(xml ?? '', tag => {
    if (tag.name === 'rPh') phonetic = tag.open && !tag.close;
    if (tag.name === 't') inText = tag.open && !tag.close;
    if (tag.name === 'si' && tag.open) current = '';
    if (tag.name === 'si' && tag.close) strings.push(current);
  }, text => { if (inText && !phonetic) current += text; });
  return strings;
}

/** One sheet as numbered CSV lines. Columns keep their places; empty rows are left out. */
function sheet(xml: string, shared: string[], styles: NumberStyle[], date1904: boolean): string {
  const lines: string[] = [];
  let length = 0;
  let row: string[] = [];
  let rowNumber = 0;
  let cell: { column: number; type: string; style: number; value: string; formula: string } | undefined;
  let reading: 'value' | 'formula' | undefined;
  walk(xml, tag => {
    if (length > MAX_OFFICE_CHARS) return;
    if (tag.name === 'row' && tag.open) { row = []; rowNumber = Number(tag.attr('r') ?? rowNumber + 1); }
    if (tag.name === 'c' && tag.open) {
      const ref = tag.attr('r');
      cell = { column: ref ? columnIndex(ref) : row.length, type: tag.attr('t') ?? 'n', style: Number(tag.attr('s') ?? 0), value: '', formula: '' };
    }
    // <t> holds an inline string's text.
    if (tag.name === 'v' || tag.name === 't') reading = tag.open && !tag.close ? 'value' : undefined;
    if (tag.name === 'f') reading = tag.open && !tag.close ? 'formula' : undefined;
    if (tag.name === 'c' && tag.close && cell) {
      const { column, type, style, value, formula } = cell;
      const shown = value === '' ? (formula && `=${formula}`)
        : type === 's' ? shared[Number(value)] ?? ''
        : type === 'b' ? (value === '1' ? 'TRUE' : 'FALSE')
        : type === 'n' ? formatNumber(value, styles[style] ?? 'plain', date1904)
        : value;
      if (shown !== '' && column >= 0 && column < MAX_COLUMNS) row[column] = shown;
      cell = undefined;
    }
    if (tag.name === 'row' && tag.close && row.length > 0) {
      const line = `${rowNumber}: ${Array.from(row, v => csv(v ?? '')).join(',')}`;
      lines.push(line);
      length += line.length;
    }
  }, text => {
    if (cell && reading === 'value') cell.value += text;
    if (cell && reading === 'formula') cell.formula += text;
  });
  return lines.join('\n');
}

function xlsx(parts: Map<string, string>): string {
  const rels = relationships(parts.get('xl/_rels/workbook.xml.rels'), 'xl');
  const sheets: { name: string; path: string; hidden: boolean }[] = [];
  let date1904 = false;
  walk(parts.get('xl/workbook.xml') ?? '', tag => {
    if (tag.name === 'workbookPr') date1904 = ['1', 'true'].includes(tag.attr('date1904') ?? '');
    const path = tag.name === 'sheet' && tag.open ? rels.get(tag.attr('r:id') ?? '')?.target : undefined;
    if (path) sheets.push({ name: tag.attr('name') ?? '', path, hidden: (tag.attr('state') ?? 'visible') !== 'visible' });
  });
  if (sheets.length === 0) throw new Error('no sheets inside');
  const shared = sharedStrings(parts.get('xl/sharedStrings.xml'));
  const styles = numberStyles(parts.get('xl/styles.xml'));
  return sheets
    .map(s => `## Sheet: ${s.name}${s.hidden ? ' (hidden)' : ''}\n${sheet(parts.get(s.path) ?? '', shared, styles, date1904)}`)
    .join('\n\n');
}
