import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import pino from 'pino';
import { FileParseHandler } from './handler.js';
import { MAX_OFFICE_CHARS, readOffice } from './office.js';
import type { ToolContext } from '../../src/skills/types.js';

const require = createRequire(import.meta.url);
const yazl = require('yazl') as {
  ZipFile: new () => { addBuffer(data: Buffer, name: string): void; end(): void; outputStream: NodeJS.ReadableStream };
};

async function zip(files: Record<string, string>): Promise<Buffer> {
  const archive = new yazl.ZipFile();
  for (const [name, content] of Object.entries(files)) archive.addBuffer(Buffer.from(content), name);
  archive.end();
  const chunks: Buffer[] = [];
  for await (const chunk of archive.outputStream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

const rels = (entries: [string, string, string?][]) =>
  `<Relationships>${entries.map(([id, target, type]) => `<Relationship Id="${id}" Target="${target}" Type="${type ?? 'x'}"/>`).join('')}</Relationships>`;

const word = () => zip({
  'word/document.xml': `<?xml version="1.0"?><w:document><w:body>
    <w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>Term sheet &amp; </w:t></w:r><w:r><w:t xml:space="preserve">side letter</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Amount</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>$2M</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:p><w:del><w:r><w:delText>struck out</w:delText></w:r></w:del></w:p>
  </w:body></w:document>`,
});

describe('readOffice', () => {
  it('reads Word paragraphs and tables, leaving out deleted text', async () => {
    const { text } = await readOffice(await word(), 'docx');
    expect(text).toBe('Term sheet & side letter\nAmount | $2M');
  });

  it('reads Excel sheets as numbered rows, showing dates, percentages and uncached formulas', async () => {
    const buffer = await zip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="Model" r:id="r1"/><sheet name="Notes" r:id="r2" state="hidden"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': rels([['r1', 'worksheets/sheet1.xml'], ['r2', '/xl/worksheets/sheet2.xml']]),
      'xl/sharedStrings.xml': '<sst><si><t>Revenue, net</t></si><si><r><t>Gro</t></r><r><t>wth</t></r></si></sst>',
      'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="0.0%"/></numFmts>'
        + '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData>'
        + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>'
        + '<row r="3"><c r="A3" s="1"><v>45658</v></c><c r="B3" s="2"><v>0.15</v></c><c r="C3"><f>SUM(A1:A2)</f></c><c r="D3"><v>0.30000000000000004</v></c></row>'
        + '<row r="4"/></sheetData></worksheet>',
      'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>draft</t></is></c></row></sheetData></worksheet>',
    });
    const { text } = await readOffice(buffer, 'xlsx');
    expect(text).toBe('## Sheet: Model\n1: "Revenue, net",,Growth\n3: 2025-01-01,15%,=SUM(A1:A2),0.3\n\n## Sheet: Notes (hidden)\n1: draft');
  });

  it('reads PowerPoint slides in presentation order, with speaker notes', async () => {
    const slide = (text: string) => `<p:sld><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`;
    const buffer = await zip({
      'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="r2"/><p:sldId id="257" r:id="r1"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels': rels([['r1', 'slides/slide1.xml'], ['r2', 'slides/slide2.xml']]),
      'ppt/slides/slide1.xml': slide('The ask'),
      'ppt/slides/slide2.xml': slide('The problem'),
      'ppt/slides/_rels/slide2.xml.rels': rels([['n', '../notesSlides/notesSlide1.xml', 'http://x/notesSlide']]),
      'ppt/notesSlides/notesSlide1.xml': `<p:notes><a:p><a:r><a:t>Lead with churn</a:t></a:r></a:p><a:p><a:fld><a:t>1</a:t></a:fld></a:p></p:notes>`,
    });
    const { text } = await readOffice(buffer, 'pptx');
    expect(text).toBe('## Slide 1\nThe problem\nNotes: Lead with churn\n\n## Slide 2\nThe ask');
  });

  it('cuts a very long file and says so', async () => {
    const buffer = await zip({ 'word/document.xml': `<w:p><w:r><w:t>${'a'.repeat(MAX_OFFICE_CHARS + 10)}</w:t></w:r></w:p>` });
    const { text, truncated } = await readOffice(buffer, 'docx');
    expect(truncated).toBe(true);
    expect(text).toContain('[truncated');
  });

  it('refuses a part that unpacks to an enormous size', async () => {
    const buffer = await zip({ 'word/document.xml': ' '.repeat(31 * 1024 * 1024) });
    await expect(readOffice(buffer, 'docx')).rejects.toThrow('too large');
  });
});

describe('file-parse with Office files', () => {
  const run = (input: Record<string, unknown>) => new FileParseHandler().execute({
    input, secret: () => '', log: pino({ level: 'silent' }), infraLlm: { classify: vi.fn(), extract: vi.fn() },
  } as unknown as ToolContext);

  it('picks the parser from the filename when mail sends a generic type', async () => {
    const result = await run({ content_base64: (await word()).toString('base64'), mime_type: 'application/octet-stream', filename: 'Terms.DOCX' });
    expect(result).toMatchObject({ success: true, data: { type: 'docx', confidence: 1.0 } });
  });

  it('fails plainly on a broken file and names the way out for old formats', async () => {
    expect(await run({ content_base64: Buffer.from('nope').toString('base64'), filename: 'a.xlsx' }))
      .toMatchObject({ success: false, error: expect.stringContaining('corrupt') });
    expect(await run({ content_base64: 'AAAA', mime_type: 'application/msword', filename: 'a.doc' }))
      .toMatchObject({ success: false, error: expect.stringContaining('.docx') });
  });
});
