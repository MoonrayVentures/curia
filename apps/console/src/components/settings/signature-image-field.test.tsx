// @vitest-environment happy-dom
// Pasting a picture into the signature: it is uploaded and its public address filled in; a still
// PNG says how to keep a GIF moving; other files are refused before anything is sent.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SignatureImageField } from './SignatureImageField.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.unstubAllGlobals(); });

async function paste(file: File) {
  const onChange = vi.fn();
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ path: '/signature-images/abc.gif' })));
  vi.stubGlobal('fetch', fetchMock);
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(<SignatureImageField value="" onChange={onChange} />); });
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files: [file] } });
  await act(async () => { host.querySelector('input[type="url"]')!.dispatchEvent(event); });
  // Reading the file and uploading it are asynchronous, and React shows nothing until act() returns:
  // so wait in short acts for the outcome, not for one fixed time.
  const status = () => host.querySelector('[role="status"]')!.textContent ?? '';
  for (let tries = 0; tries < 200 && /Optional|Uploading/.test(status()); tries += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  return { host, onChange, fetchMock };
}

const file = (type: string) => new File(['GIF89a'], 'a', { type });

describe('SignatureImageField', () => {
  it('uploads a pasted GIF and fills in its address', async () => {
    const { host, onChange, fetchMock } = await paste(file('image/gif'));
    expect(fetchMock).toHaveBeenCalledWith('/api/identity/signature-image', expect.objectContaining({ method: 'POST' }));
    expect(onChange).toHaveBeenCalledWith(`${window.location.origin}/signature-images/abc.gif`);
    expect(host.textContent).toContain('Image added');
  });

  it('says a pasted PNG is a still picture', async () => {
    const { host } = await paste(file('image/png'));
    expect(host.textContent).toContain('still picture');
  });

  it('refuses other files without sending them', async () => {
    const { host, fetchMock } = await paste(file('text/html'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Use a GIF, PNG or JPEG.');
  });
});
