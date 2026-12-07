// Contacts → Organizations (ADR-103): one row per company email domain, with a suggested name and an
// optional project. Nothing changes until the owner applies the selected rows.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { MobileMenuContext } from '../context/MobileMenu.js';
import { Sidebar } from '../components/Sidebar.js';
import { Topbar } from '../components/Topbar.js';
import { useTheme } from '../hooks/useTheme.js';
import { projectContactsClient, type DomainRow, type ProjectContactsClient } from './project-contacts-data.js';
import type { VentureLoad, VentureNode } from './venture-data.js';
import { pathNames } from './venture-utils.js';
import '../styles/projects.css';

type Data = { domains: DomainRow[]; nodes: VentureNode[] };
interface Edit { organization?: string; projectId?: string; chosen?: boolean }

const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');
const FROM_LABEL = { website: 'from their website', model: 'model’s knowledge, check it', address: 'guessed from the address, check it' } as const;

export function ContactOrganizations({ client = projectContactsClient }: { client?: ProjectContactsClient }) {
  const [load, setLoad] = useState<VentureLoad<Data> | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [showDone, setShowDone] = useState(false);
  const [looking, setLooking] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const started = useRef(false);

  const refresh = useCallback(async () => {
    const result = await client.loadDomains();
    setLoad(result);
    return result;
  }, [client]);

  // Name the domains that have no suggestion yet, a batch at a time, showing each batch as it lands.
  const lookUp = useCallback(async () => {
    let result = await refresh();
    const unnamed = () => (result.state === 'ok' ? result.data.domains.filter(d => d.suggestedName === null && !d.reviewed).length : 0);
    try {
      while (unnamed() > 0) {
        setLooking(`Looking up names: ${unnamed()} to go…`);
        const batch = await client.suggest();
        if (batch.suggested === 0) break;
        result = await refresh();
      }
    } catch (err) {
      setNote({ kind: 'error', text: `Could not look up names. ${said(err)}` });
    }
    setLooking('');
  }, [client, refresh]);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void lookUp();
  }, [lookUp]);

  const data = load?.state === 'ok' ? load.data : null;
  const rows = data?.domains.filter(d => showDone || !d.reviewed) ?? [];
  const projects = data?.nodes.filter(n => !n.archivedAt) ?? [];
  const nameOf = (d: DomainRow) => edits[d.domain]?.organization ?? d.organization ?? d.suggestedName ?? '';
  const projectOf = (d: DomainRow) => edits[d.domain]?.projectId ?? d.projectId ?? '';
  // Only names a website settled start selected; anything edited is selected too.
  const isChosen = (d: DomainRow) => edits[d.domain]?.chosen ?? (!d.reviewed && d.suggestedFrom === 'website');
  const chosen = rows.filter(d => isChosen(d) && nameOf(d).trim() !== '');
  const edit = (domain: string, change: Edit) => setEdits(all => ({ ...all, [domain]: { ...all[domain], ...change } }));

  async function apply() {
    setBusy(true);
    setNote(null);
    try {
      const done = await client.apply(chosen.map(d => ({ domain: d.domain, organization: nameOf(d).trim(), projectId: projectOf(d) || null })));
      setNote({ kind: 'ok', text: `Saved. ${done.named} contacts given an organization, ${done.assigned} added to projects.` });
      setEdits({});
    } catch (err) {
      setNote({ kind: 'error', text: said(err) });
    }
    await refresh();
    setBusy(false);
  }

  return (
    <section className="bud-card" aria-labelledby="orgs-h">
      <div className="bud-card-head">
        <div>
          <h2 id="orgs-h" className="bud-card-title">Organizations</h2>
          <p className="bud-hint">Company domains among your contacts. Check the names, pick a project if one applies, and apply. Organization fields you filled in yourself are kept. <Link to="/contacts">Back to contacts</Link>.</p>
        </div>
        <div className="ven-actions">
          <label className="bud-hint"><input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)} /> Show applied</label>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy || rows.length === 0}
            onClick={() => rows.forEach(d => edit(d.domain, { chosen: true }))}>Select all</button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || chosen.length === 0} onClick={() => void apply()}>
            Apply {chosen.length} selected
          </button>
        </div>
      </div>
      {looking && <p className="bud-hint" role="status">{looking}</p>}
      {note && <p className={note.kind === 'error' ? 'bud-error' : 'bud-hint'} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</p>}
      {load === null && <p className="dash-card-quiet">Loading…</p>}
      {load && load.state !== 'ok' && <p className="bud-error" role="alert">{load.state === 'locked' ? 'Sign in again to see this.' : load.message}</p>}
      {data && rows.length === 0 && <p className="dash-card-quiet">Nothing left to review.</p>}
      {data && (
        <ul className="ven-tree">{rows.map(d => (
          <li key={d.domain} className="org-row">
            <input type="checkbox" aria-label={`Select ${d.domain}`} checked={isChosen(d)} onChange={e => edit(d.domain, { chosen: e.target.checked })} />
            <div className="org-who">
              <div>{d.domain}</div>
              <div className="bud-hint">
                {d.people} {d.people === 1 ? 'person' : 'people'}: {d.names.join(', ')}{d.people > d.names.length ? '…' : ''}
                {d.suggestedFrom && !d.reviewed ? ` · ${FROM_LABEL[d.suggestedFrom]}` : ''}
                {d.reviewed ? ' · applied' : ''}
              </div>
            </div>
            <input className="bud-input" aria-label={`Organization for ${d.domain}`} value={nameOf(d)}
              onChange={e => edit(d.domain, { organization: e.target.value, chosen: true })} />
            <select className="bud-input" aria-label={`Project for ${d.domain}`} value={projectOf(d)}
              onChange={e => edit(d.domain, { projectId: e.target.value, chosen: true })}>
              <option value="">No project</option>
              {projects.map(n => <option key={n.id} value={n.id}>{pathNames(projects, n.id)}</option>)}
            </select>
          </li>
        ))}</ul>
      )}
    </section>
  );
}

export default function ContactOrganizationsPage() {
  const [theme, setTheme] = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);
  useEffect(() => {
    document.documentElement.dataset['mobileSidebar'] = mobileOpen ? 'open' : '';
  }, [mobileOpen]);
  return (
    <MobileMenuContext.Provider value={{ open: mobileOpen, setOpen: setMobileOpen }}>
      <div className="app-root">
        <Sidebar activeView="contacts" theme={theme} onThemeChange={setTheme} />
        {mobileOpen && <div className="sidebar-backdrop" onClick={() => setMobileOpen(false)} aria-hidden="true" />}
        <main className="main">
          <Topbar crumb="Memory" title="Contacts" />
          <div className="org-page">
            <ContactOrganizations />
          </div>
        </main>
      </div>
    </MobileMenuContext.Provider>
  );
}
