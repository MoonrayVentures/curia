// A project's Email tab (ADR-102): which mailboxes the project uses, who answers mail there, and what may be sent from
// where. A mailbox can serve several projects; each project keeps its own settings for it. A sub-project does not get its
// parent's mailboxes.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useParams } from '@tanstack/react-router';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import {
  ventureMailboxesClient, type InboundHandling, type Mailbox, type MailboxLink, type ProjectMailboxes, type SendMode,
  type VentureMailboxesClient,
} from './venture-mailboxes-data.js';
import type { VentureLoad } from './venture-data.js';
import { pathNames } from './venture-utils.js';

const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');
const label = (m: Mailbox): string => m.address ?? m.name;
const owner = (m: Mailbox): string => (m.ownerKind === 'agent' ? 'Assistant’s mailbox' : 'Your mailbox');
const SEND_LABEL: Record<SendMode, string> = { draft_only: 'Draft only', ask: 'Ask me before sending', auto: 'Send automatically' };
const HANDLING_LABEL: Record<InboundHandling, string> = {
  triage: 'Sort and draft for me', conversational: 'Assistant answers the sender',
};

function ConnectForm({ busy, onSubmit, onCancel }: { busy: boolean; onSubmit: (address: string, grantId: string) => Promise<string | null>; onCancel: () => void }) {
  const [address, setAddress] = useState('');
  const [grantId, setGrantId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  async function go(e: FormEvent) {
    e.preventDefault();
    const refused = await onSubmit(address.trim(), grantId.trim());
    setError(refused);
    if (!refused) setGrantId(''); // the grant id is not kept in the page
  }
  return (
    <form className="ven-form" onSubmit={e => void go(e)}>
      <p className="bud-hint ven-form-note">For one of your own mailboxes. Connect it in the Nylas dashboard first, then paste its grant ID here. The assistant’s own accounts are added in Settings, under Email accounts.</p>
      <label className="bud-field" htmlFor={`${id}-a`}><span>Email address</span>
        <input id={`${id}-a`} className="bud-input" type="email" required value={address} onChange={e => setAddress(e.target.value)} />
      </label>
      <label className="bud-field" htmlFor={`${id}-g`}><span>Nylas grant ID</span>
        {/* Masked by style, not type="password": next to an email field that makes password managers offer to save it as a login. */}
        <input id={`${id}-g`} className="bud-input ven-masked" type="text" autoComplete="off" spellCheck={false} required value={grantId} onChange={e => setGrantId(e.target.value)} />
      </label>
      {error && <p className="bud-error" role="alert">{error}</p>}
      <div className="ven-form-actions">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Checking…' : 'Connect'}</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

export function ProjectMailboxes({ nodeId, client = ventureMailboxesClient }: { nodeId: string; client?: VentureMailboxesClient }) {
  const [load, setLoad] = useState<VentureLoad<ProjectMailboxes> | null>(null);
  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [adding, setAdding] = useState('');
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const asked = useRef(0);
  const id = useId();

  // Only the latest answer is applied.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadMailboxes(nodeId);
    if (asked.current === mine) setLoad(result);
  }, [client, nodeId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const data = load?.state === 'ok' ? load.data : null;
  const node = data?.nodes.find(n => n.id === nodeId) ?? null;
  const byId = new Map(data?.mailboxes.map(m => [m.id, m]) ?? []);
  const linked = new Set(data?.links.map(l => l.mailboxId) ?? []);
  const unlinked = data?.mailboxes.filter(m => !linked.has(m.id)) ?? [];
  const senders = data?.mailboxes.filter(m => m.canSend && m.enabled) ?? [];

  /** Run a change, then read everything again. Returns the server's words on a refusal. */
  async function change(work: () => Promise<unknown>, done?: string): Promise<string | null> {
    setBusy(true);
    setNote(null);
    try {
      await work();
    } catch (err) {
      setBusy(false);
      setNote({ kind: 'error', text: said(err) });
      return said(err);
    }
    await refresh();
    setBusy(false);
    if (done) setNote({ kind: 'ok', text: done });
    return null;
  }

  function row(link: MailboxLink) {
    const mailbox = byId.get(link.mailboxId);
    if (!mailbox) return null;
    const name = label(mailbox);
    const sender = link.replyFromMailboxId ? byId.get(link.replyFromMailboxId) : mailbox;
    const canSend = sender?.canSend ?? false;
    return (
      <li key={link.mailboxId} className="ven-node">
        <div className="ven-node-row">
          <div className="ven-node-main">
            <span className="ven-node-name">{name}</span>
            <span className="bud-hint">{owner(mailbox)}{mailbox.connected ? '' : ' · Not connected'}{mailbox.enabled ? '' : ' · Off'}</span>
          </div>
          <div className="ven-actions">
            <label className="ven-check">
              <input type="checkbox" checked={link.isDefault} disabled={busy}
                onChange={e => void change(() => client.change(nodeId, mailbox.id, { isDefault: e.target.checked }))} /> Default project for this mailbox
            </label>
            <button type="button" className="bud-link" disabled={busy} onClick={() => void change(() => client.unlink(nodeId, mailbox.id), `${name} removed from this project.`)}>Remove</button>
          </div>
        </div>
        <div className="bud-row">
          <label className="bud-field"><span>Incoming mail</span>
            <select className="bud-input" aria-label={`Incoming mail in ${name}`} value={link.inboundHandling} disabled={busy}
              onChange={e => void change(() => client.change(nodeId, mailbox.id, { inboundHandling: e.target.value as InboundHandling }))}>
              <option value="triage">{HANDLING_LABEL.triage}</option>
              <option value="conversational" disabled={!mailbox.canSend}>{HANDLING_LABEL.conversational}</option>
            </select>
          </label>
          <label className="bud-field"><span>Send from</span>
            <select className="bud-input" aria-label={`Send from, for ${name}`} value={link.replyFromMailboxId ?? ''} disabled={busy}
              onChange={e => void change(() => client.change(nodeId, mailbox.id, { replyFromMailboxId: e.target.value || null }))}>
              <option value="">This mailbox{mailbox.canSend ? '' : ' (drafts only)'}</option>
              {senders.filter(s => s.id !== mailbox.id).map(s => <option key={s.id} value={s.id}>{label(s)}</option>)}
            </select>
          </label>
          <label className="bud-field"><span>Sending</span>
            <select className="bud-input" aria-label={`Sending, for ${name}`} value={link.sendMode} disabled={busy}
              onChange={e => void change(() => client.change(nodeId, mailbox.id, { sendMode: e.target.value as SendMode }))}>
              {(Object.keys(SEND_LABEL) as SendMode[]).map(m => <option key={m} value={m} disabled={m !== 'draft_only' && !canSend}>{SEND_LABEL[m]}</option>)}
            </select>
          </label>
        </div>
      </li>
    );
  }

  return (
    <ProjectsShell active="mailboxes" nodeId={nodeId}>
      <ProjectsGate load={load} />
      {data && (
        <section className="dash-card" aria-labelledby="ven-mail-h">
          <div className="ven-head">
            <div>
              <h2 id="ven-mail-h" className="dash-card-title">Email{node ? ` · ${pathNames(data.nodes, nodeId).join(' › ')}` : ''}</h2>
              <p className="bud-hint">The mailboxes this project uses. Your own mailboxes never send: choose the assistant’s mailbox under Send from to allow sending.</p>
              <p className="bud-hint" role="note">These settings are saved, but sorting mail into projects, drafting and sending do not use them yet.</p>
            </div>
            <div className="ven-actions">
              {!connecting && <button type="button" className="btn btn-primary btn-sm" onClick={() => setConnecting(true)}>Connect a mailbox</button>}
            </div>
          </div>
          {connecting && (
            <ConnectForm busy={busy} onCancel={() => setConnecting(false)}
              onSubmit={async (address, grantId) => {
                const refused = await change(() => client.connect(nodeId, address, grantId), `${address} connected.`);
                if (refused) setNote(null); // the form says it; once is enough
                else setConnecting(false);
                return refused;
              }} />
          )}
          {unlinked.length > 0 && (
            <form className="ven-inline ven-mail-add" onSubmit={e => { e.preventDefault(); if (adding) void change(() => client.link(nodeId, adding), 'Mailbox added.').then(err => { if (!err) setAdding(''); }); }}>
              <label className="bud-hint" htmlFor={`${id}-add`}>Add a mailbox you already have</label>
              <select id={`${id}-add`} className="bud-input" value={adding} onChange={e => setAdding(e.target.value)}>
                <option value="">Choose…</option>
                {unlinked.map(m => <option key={m.id} value={m.id}>{label(m)} ({owner(m).toLowerCase()})</option>)}
              </select>
              <button type="submit" className="btn btn-secondary btn-sm" disabled={busy || !adding}>Add</button>
            </form>
          )}
          {note && <p className={note.kind === 'error' ? 'bud-error' : 'bud-hint'} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</p>}
          {data.links.length === 0
            ? <p className="dash-card-quiet">No mailboxes yet.</p>
            : <ul className="ven-tree">{data.links.map(row)}</ul>}
        </section>
      )}
    </ProjectsShell>
  );
}

export default function ProjectMailboxesRoute() {
  const { nodeId } = useParams({ from: '/authed/projects/$nodeId/mailboxes' });
  return <ProjectMailboxes nodeId={nodeId} />;
}
