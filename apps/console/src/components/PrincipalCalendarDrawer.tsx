// The principal's own calendar, shown as one more row on Settings → Channels. It is not a channel adapter, so it has no
// registry lifecycle: it is connected or it is not.
import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../api.js';

interface CalendarStatus {
  connected: boolean;
  address: string | null;
  mailAccess: boolean;
  problem: string | null;
  restartNeeded: boolean;
}

export const CALENDAR_DESCRIPTION = 'Your calendar via Nylas. The assistant reads it and books on it.';

export interface PrincipalCalendar {
  status: CalendarStatus | null;
  busy: boolean;
  error: string | null;
  /** The calendar's place in the page's channel states. */
  state: 'enabled' | 'installed' | 'uninstalled';
  connect: (grantId: string) => Promise<boolean>;
  disconnect: () => Promise<boolean>;
}

export function usePrincipalCalendar(): PrincipalCalendar {
  const [status, setStatus] = useState<CalendarStatus | null>(null);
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

  return {
    status,
    busy,
    error,
    state: !status?.connected ? 'uninstalled' : status.problem ? 'installed' : 'enabled',
    connect: (grantId) =>
      call({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ grantId }) }),
    disconnect: () => call({ method: 'DELETE' }),
  };
}

export function PrincipalCalendarDrawer({ calendar, onClose }: { calendar: PrincipalCalendar; onClose: () => void }) {
  const { status, busy, error } = calendar;
  const [grantId, setGrantId] = useState('');

  const connect = async () => {
    if (await calendar.connect(grantId)) setGrantId('');
  };

  return (
    <aside className="drawer">
      <div className="drawer-header">
        <div className="drawer-header-top">
          <span>channel</span>
          <button type="button" className="drawer-close" onClick={onClose} aria-label="Close">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" />
            </svg>
          </button>
        </div>
        <h2 className="drawer-title-h2">calendar</h2>
      </div>

      <div className="drawer-body">
        <div className="edit-drawer-form">
          <p className="settings-page-sub" style={{ margin: 0 }}>Connecting or disconnecting takes effect on the next restart.</p>
          {status?.restartNeeded && <p className="autonomy-error">Restart or redeploy Curia to apply your change.</p>}
          {error && <p className="autonomy-error">{error}</p>}

          <div className="form-field">
            <label>State</label>
            <span className={`status-pill ${status?.connected ? (status.problem ? 'provisional' : 'confirmed') : ''}`}>
              {status?.connected ? (status.problem ? 'needs attention' : 'connected') : 'not connected'}
            </span>
            {status?.problem && <p className="autonomy-error" style={{ margin: 0 }}>{status.problem}</p>}
          </div>

          <div className="form-field">
            <label>Description</label>
            <div>{CALENDAR_DESCRIPTION}</div>
          </div>

          {status?.connected && (
            <div className="form-field">
              <label>Account</label>
              <div>{status.address ?? '—'}</div>
              {status.mailAccess && (
                <p className="settings-page-sub" style={{ margin: 0 }}>This connection also allows access to your email.</p>
              )}
            </div>
          )}

          {status && !status.connected && (
            <div className="form-field">
              <label>Credentials</label>
              <p className="settings-page-sub" style={{ margin: '0 0 4px' }}>
                Connect your own account in the Nylas dashboard with the calendar permission, then paste its grant ID. Leave
                email permissions off to keep this calendar-only.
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
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy || grantId.trim() === ''} onClick={() => void connect()}>
                  Connect
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {status?.connected && (
        <div className="drawer-footer">
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void calendar.disconnect()}>
            Disconnect
          </button>
        </div>
      )}
    </aside>
  );
}
