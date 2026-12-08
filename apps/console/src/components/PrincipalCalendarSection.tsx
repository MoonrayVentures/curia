import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../api.js';

interface CalendarStatus {
  connected: boolean;
  address: string | null;
  mailAccess: boolean;
  problem: string | null;
  restartNeeded: boolean;
}

/** Connect the principal's own calendar, so the assistant can read it and book on it. */
export function PrincipalCalendarSection() {
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [grantId, setGrantId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const call = useCallback(async (init?: RequestInit): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/principal-calendar', init);
      const body = (await res.json()) as CalendarStatus & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setStatus(body);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void call(); }, [call]);

  const connect = async () => {
    const saved = await call({
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grantId }),
    });
    if (saved) setGrantId('');
  };

  return (
    <section aria-label="Your calendar" style={{ padding: '16px 24px', display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 720 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong>Your calendar</strong>
        {status && (
          <span className={`status-pill ${status.connected && !status.problem ? 'confirmed' : 'blocked'}`}>
            {status.connected ? (status.problem ? 'needs attention' : 'connected') : 'not connected'}
          </span>
        )}
        {status?.address && <span>{status.address}</span>}
      </div>

      {!status?.connected && (
        <>
          <p className="settings-page-sub" style={{ margin: 0 }}>
            Lets your assistant read your calendar and book on it. Connect your own account in the Nylas dashboard with the
            calendar permission, then paste its grant ID. Leave email permissions off to keep this calendar-only.
          </p>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type="password"
              autoComplete="off"
              aria-label="Nylas grant ID for your calendar"
              placeholder="Nylas grant ID"
              value={grantId}
              onChange={(e) => setGrantId(e.target.value)}
              style={{ flex: 1 }}
            />
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || grantId.trim() === ''} onClick={() => void connect()}>
              Connect
            </button>
          </div>
        </>
      )}

      {status?.problem && <p className="autonomy-error" style={{ margin: 0 }}>{status.problem}</p>}
      {status?.mailAccess && (
        <p className="settings-page-sub" style={{ margin: 0 }}>This connection also allows access to your email.</p>
      )}
      {status?.restartNeeded && (
        <p className="settings-page-sub" style={{ margin: 0 }}>Restart or redeploy Curia for this to take effect.</p>
      )}
      {status?.connected && (
        <div>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void call({ method: 'DELETE' })}>
            Disconnect
          </button>
        </div>
      )}
      {error && <p className="autonomy-error" style={{ margin: 0 }}>{error}</p>}
    </section>
  );
}
