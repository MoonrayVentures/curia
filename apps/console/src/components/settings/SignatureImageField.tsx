// The picture under the email signature: paste it, drop it, choose a file, or give an address.
// Curia stores a pasted image and fills in its public address; "Save" then applies it.
import { useState } from 'react';
import { apiFetch } from '../../api';
import { errorMessage } from './ConfigHistory';

const MAX_BYTES = 2 * 1024 * 1024;
const TYPES = ['image/gif', 'image/png', 'image/jpeg'];

function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    // A data URL is "data:<type>;base64,<data>".
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    reader.readAsDataURL(file);
  });
}

export function SignatureImageField({ value, onChange }: { value: string; onChange: (url: string) => void }) {
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  async function upload(file: File, pasted: boolean) {
    if (!TYPES.includes(file.type)) return setStatus('Use a GIF, PNG or JPEG.');
    if (file.size > MAX_BYTES) return setStatus('That image is over 2 MB. Use a smaller one.');
    setBusy(true);
    setStatus('Uploading…');
    try {
      const res = await apiFetch('/api/identity/signature-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: await base64Of(file) }),
      });
      if (!res.ok) throw new Error(await errorMessage(res));
      const { path } = await res.json() as { path: string };
      onChange(`${window.location.origin}${path}`);
      // "Copy image" on a web page puts a still PNG on the clipboard, even for an animated GIF.
      setStatus(pasted && file.type === 'image/png'
        ? 'Added as a still picture. For an animated GIF, drop the .gif file here or choose it. Then Save.'
        : 'Image added. Save to use it.');
    } catch (err) {
      console.error('[SignatureImageField] upload failed:', err);
      setStatus(`Error: ${err instanceof Error ? err.message : 'upload failed'}`);
    } finally {
      setBusy(false);
    }
  }

  function take(files: FileList | undefined, pasted: boolean, event: { preventDefault: () => void }) {
    const file = files?.[0];
    if (!file) return; // pasted text goes into the address box as usual
    event.preventDefault();
    void upload(file, pasted);
  }

  return (
    <div
      className="wizard-field"
      onPaste={e => take(e.clipboardData?.files, true, e)}
      onDragOver={e => e.preventDefault()}
      onDrop={e => { e.preventDefault(); take(e.dataTransfer?.files, false, e); }}
    >
      <label htmlFor="asst-signature-logo">Signature image</label>
      <input
        id="asst-signature-logo"
        type="url"
        placeholder="Paste or drop an image here, or enter its https:// address"
        value={value}
        onChange={e => onChange(e.target.value)}
      />
      <input
        type="file"
        accept={TYPES.join(',')}
        aria-label="Choose a signature image file"
        disabled={busy}
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = ''; // so choosing the same file again still fires
          if (file) void upload(file, false);
        }}
      />
      {value.startsWith(`${window.location.origin}/`) && (
        <img src={value} alt="Signature image preview" width={160} />
      )}
      {value && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => { onChange(''); setStatus(''); }}>
          Remove image
        </button>
      )}
      <p className="settings-muted-hint" role="status">
        {status || 'Optional. Shown 160 pixels wide under the signature. Anyone receiving your email can see it.'}
      </p>
    </div>
  );
}
