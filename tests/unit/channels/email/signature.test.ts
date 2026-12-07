import { describe, expect, it } from 'vitest';
import { bodyEndsWithSignature, emailSignatureHtml, stripModelSignOff } from '../../../../src/channels/email/signature.js';

// #2138: the model's own sign-off is dropped so the gateway's signature is the only one.
describe('stripModelSignOff', () => {
  const persona = { displayName: 'Nathan Curia', title: 'Digital EA', emailSignature: 'Nathan Curia\nOffice of the CEO' };
  const signature = 'Nathan Curia\nOffice of the CEO';
  const strip = (body: string) => stripModelSignOff(body, persona, signature);
  const BODY = 'It still just needs a date and time from you.';

  it('drops first name over the signature line (the incident)', () => {
    expect(strip(`${BODY}\n\nNathan\nOffice of the CEO`)).toBe(BODY);
  });

  it('drops name over the persona title', () => {
    expect(strip(`${BODY}\n\nNathan Curia\nDigital EA`)).toBe(BODY);
  });

  it('drops exactly the configured signature', () => {
    expect(strip(`${BODY}\n\nNathan Curia\nOffice of the CEO`)).toBe(BODY);
  });

  it('drops a bare first name, keeping the valediction above it', () => {
    expect(strip(`${BODY}\n\nBest,\nNathan`)).toBe(`${BODY}\n\nBest,`);
  });

  it('drops emphasis, delimiters, dashes and one-line forms', () => {
    expect(strip(`${BODY}\n\n--\n**Nathan Curia**\n*Digital EA*\n`)).toBe(BODY);
    expect(strip(`${BODY}\n\n— Nathan`)).toBe(BODY);
    expect(strip(`${BODY}\n\nNathan Curia, Digital EA`)).toBe(BODY);
    expect(strip(`${BODY}\r\n\r\nNathan Curia | Office of the CEO\r\n`)).toBe(BODY);
  });

  it('leaves a body with no sign-off alone', () => {
    expect(strip(BODY)).toBe(BODY);
    expect(strip(`${BODY}\n\nThanks!`)).toBe(`${BODY}\n\nThanks!`);
  });

  it('leaves a last line that mentions the name in a sentence', () => {
    const body = `${BODY}\n\nNathan will follow up Monday.`;
    expect(strip(body)).toBe(body);
  });

  it('stops at the first line that is not a sign-off', () => {
    expect(strip(`Nathan\n\n${BODY}\n\nNathan`)).toBe(`Nathan\n\n${BODY}`);
  });

  it('leaves a body that is nothing but a sign-off', () => {
    expect(strip('Nathan Curia\nOffice of the CEO')).toBe('Nathan Curia\nOffice of the CEO');
  });
});

describe('formatted signature', () => {
  it('renders bold, italic and links, and leaves delimiters as written', () => {
    const html = emailSignatureHtml('--\n**Seth Curia**\n*Digital EA*\n[Moonray](https://example.com/a_b*c*?x=1&y=2)');
    expect(html).toContain('--<br>');
    expect(html).toContain('<strong>Seth Curia</strong>');
    expect(html).toContain('<em>Digital EA</em>');
    expect(html).toContain('<a href="https://example.com/a_b*c*?x=1&amp;y=2">Moonray</a>');
  });

  it('does not link other schemes or let markup through', () => {
    const html = emailSignatureHtml('[x](javascript:alert(1)) <script>');
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('<script>');
  });

  it('adds the logo only for a usable https address', () => {
    expect(emailSignatureHtml('Seth', 'https://example.com/logo.png')).toContain('<img src="https://example.com/logo.png"');
    for (const bad of ['http://example.com/l.png', 'https://example.com/a b.png', 'https://x.com/"onerror="y', 'logo.png', '']) {
      expect(emailSignatureHtml('Seth', bad)).not.toContain('<img');
    }
    expect(emailSignatureHtml(undefined, 'https://example.com/logo.png')).toBe('');
  });

  it('recognises a body already signed with the link text', () => {
    expect(bodyEndsWithSignature('Hello\n\nSeth\nMoonray', 'Seth\n[Moonray](https://example.com)')).toBe(true);
  });
});

describe('signature image layout', () => {
  const IMAGE = 'https://example.com/moon.gif';

  it('puts the image left of the text, with the delimiter above both', () => {
    const html = emailSignatureHtml('--\n**Seth Curia**\nMoonray Ventures', IMAGE);
    const at = (part: string) => html.indexOf(part);
    expect(at('<p>--</p>')).toBeGreaterThan(-1);
    expect(at('<p>--</p>')).toBeLessThan(at('<table'));
    expect(at('<img')).toBeLessThan(at('<strong>Seth Curia</strong><br>\nMoonray Ventures</td>'));
    expect(html).toContain('width="80"');
  });

  it('adds no delimiter of its own', () => {
    expect(emailSignatureHtml('Seth', IMAGE)).not.toContain('<p>');
  });

  it('stays a plain paragraph without an image', () => {
    expect(emailSignatureHtml('Seth\nMoonray')).not.toContain('<table');
  });
});
