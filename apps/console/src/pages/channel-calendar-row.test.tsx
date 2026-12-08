// @vitest-environment happy-dom
// The calendar sits in the Channels table like any channel and opens the same kind of drawer.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('../components/Sidebar.js', () => ({ Sidebar: () => <nav /> }));
vi.mock('../components/Topbar.js', () => ({ Topbar: () => <header /> }));
vi.mock('../hooks/useTheme.js', () => ({ useTheme: () => ['light', () => undefined] }));
vi.mock('../api.js', () => ({
  apiFetch: async (url: string) => ({
    ok: true,
    json: async () =>
      url === '/api/principal-calendar'
        ? { connected: true, address: 'owner@example.com', mailAccess: false, problem: null, restartNeeded: false }
        : { channels: [] },
  }),
}));

import { ChannelsPage } from './ChannelSettings.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('calendar on the Channels page', () => {
  it('is a table row with a state, and opens a drawer', async () => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => { root.render(<ChannelsPage />); });
    const row = host.querySelector('tbody tr');
    expect(row?.textContent).toContain('calendar');
    expect(row?.textContent).toContain('enabled');
    expect(host.querySelector('aside')).toBeNull();
    await act(async () => { (row as HTMLElement).click(); });
    expect(host.querySelector('aside')?.textContent).toContain('owner@example.com');
  });
});
