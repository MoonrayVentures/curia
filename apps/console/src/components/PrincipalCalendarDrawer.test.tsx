// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const apiFetch = vi.fn();
vi.mock('../api.js', () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }));

import { PrincipalCalendarDrawer, usePrincipalCalendar } from './PrincipalCalendarDrawer.js';

function Harness() {
  return <PrincipalCalendarDrawer calendar={usePrincipalCalendar()} onClose={() => undefined} />;
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  apiFetch.mockReset();
});

async function render(body: object): Promise<string> {
  apiFetch.mockResolvedValue({ ok: true, json: async () => body });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(<Harness />); });
  return host.textContent ?? '';
}

describe('PrincipalCalendarDrawer', () => {
  it('asks for a grant ID when nothing is connected', async () => {
    const text = await render({ connected: false, address: null, mailAccess: false, problem: null, restartNeeded: false });
    expect(text).toContain('not connected');
    expect(host.querySelector('input')?.type).toBe('password');
  });

  it('shows the account, the email warning and the restart note', async () => {
    const text = await render({ connected: true, address: 'owner@example.com', mailAccess: true, problem: null, restartNeeded: true });
    expect(text).toContain('owner@example.com');
    expect(text).toContain('also allows access to your email');
    expect(text).toContain('Restart or redeploy');
    expect(host.querySelector('input')).toBeNull();
  });
});
