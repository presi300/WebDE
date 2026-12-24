// Settings → Devices & login → Assistants: the program the chat is with,
// and installing those on the server (src/server/chat/install.rs).

import { useEffect, useRef, useState } from 'react';
import { Bot, Download, LogIn } from 'lucide-react';
import { api, Emitter, getPath, launch, manager, toasts, type ChatPrograms as Programs, type ProgramOffer } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Badge, Button, Icon, Panel, Progress, Select, TextField } from '../../kit';
import { PasswordConfirm } from '../login/Devices';
import { confirmDialog } from '../ui';
import { useLoaded } from './state';

/** While one is being installed, how it goes is asked this often (ms). */
const LOOK_EVERY = 700;

/** Both rows show the same. */
const store = new (class extends Emitter {
  programs: Programs | null = null;
  error = '';
  private timer = 0;
  load = async () => {
    clearTimeout(this.timer);
    try {
      this.programs = await api.chatPrograms();
      this.error = '';
    } catch (e: any) {
      this.error = String(e?.message || e);
    }
    this.changed();
    // (Only while somebody looks.)
    clearTimeout(this.timer);
    if (this.programs?.install && !this.programs.install.ended && this.watched) this.timer = window.setTimeout(this.load, LOOK_EVERY);
  };
  private watched = 0;
  watch() {
    this.watched++;
    this.load();
    return () => { this.watched--; };
  }
})();

function usePrograms() {
  useEmitter(store);
  useEffect(() => store.watch(), []);
  return store.programs;
}

/** The choice that shows a field for a command of one's own. */
const OTHER = 'other';

/** The program the chat is with: one that's there, or a command. */
export function ChatWith() {
  const server = useLoaded().server;
  const programs = usePrograms();
  const [other, setOther] = useState(false);
  if (store.error && !programs) return <p className="k-error">{store.error}</p>;
  if (!server || !programs) return <p className="k-weak">Loading…</p>;
  const command = String(getPath(server.draft, 'assistants.chat') ?? '');
  const known = programs.found.find((p) => p.command === command);
  const own = !known && (other || !!command);
  const set = (v: string) => server.set('assistants.chat', v);
  return (
    <div className="set-chat">
      <Select label="Chat program" value={own ? OTHER : command} options={[['', 'None'], ...programs.found.map((p) => [p.command, p.name] as [string, string]), [OTHER, 'Another command…']]}
        onChange={(v) => { setOther(v === OTHER); if (v !== OTHER) set(v); else if (known) set(''); }} />
      {own && <TextField value={command} placeholder="my-agent --acp" aria-label="Command that starts the program" onCommit={(v) => set(v.trim())} />}
      {known?.login && programs.terminal && <Button size="sm" icon={LogIn} title="Opens the program’s login in a terminal in this session" onClick={() => logIn(known.name, known.login!, programs.terminal!)}>Log in to {known.name}</Button>}
      {known?.login && !programs.terminal && <p className="k-weak">Logging in to {known.name} requires a terminal app. Install one on the server, or run this command over SSH: <code>{known.login}</code></p>}
      {!programs.found.length && !own && <p className="k-weak">No chat programs are installed. You can install one below.</p>}
      {programs.missing.map((p) => <p key={p.name} className="k-weak">{p.name} is installed, but requires <code>{p.needs}</code> to work here.</p>)}
      {!!command && !getPath(server.draft, 'assistants.enabled') && <p className="k-weak">The chat also requires Let assistants use WebDE to be on.</p>}
    </div>
  );
}

/** WebDE never sees the login: it's between the program and the user. */
function logIn(name: string, command: string, terminal: string) {
  if (!manager.active) { toasts.show('Open a session first.'); return; }
  const script = `${command}; printf '\\nPress Enter to close this. '; read -r _`;
  launch(manager.active, `${terminal} sh -c '${script.replace(/'/g, `'\\''`)}'`, `${name}’s login`);
}

/** In MB, as downloads are given. */
const mb = (bytes: number) => Math.round(bytes / 1e6);

/** Installing, updating and removing them. */
export function ChatPrograms() {
  const server = useLoaded().server;
  const programs = usePrograms();
  const [offers, setOffers] = useState<ProgramOffer[] | null>(null);
  const [state, setState] = useState<{ looking?: boolean; error?: string }>({});
  /** The one the password is asked for. */
  const [asking, setAsking] = useState('');
  /** The one begun here, and whether it's an update. */
  const begun = useRef<{ id: string; update: boolean } | null>(null);
  const look = async () => {
    setState({ looking: true });
    try {
      setOffers((await api.programOffers()).offers);
      setState({});
    } catch (e: any) {
      setState({ error: String(e?.message || e) });
    }
  };
  const job = programs?.install;
  useEffect(() => {
    if (!job?.ended || begun.current?.id !== job.id) return;
    const { update } = begun.current;
    begun.current = null;
    if (offers) look();
    if (job.error) return;
    if (update) { toasts.show(`${job.name} updated.`, 4000, 'ok'); return; }
    server?.set('assistants.chat', job.command);
    toasts.show(`${job.name} installed. Save your changes to start using it.`, 6000, 'ok');
  }, [job?.ended, job?.id]);
  if (!programs) return store.error ? <p className="k-error">{store.error}</p> : <p className="k-weak">Loading…</p>;

  const remove = async (id: string, name: string, command: string) => {
    if (!await confirmDialog(`Remove ${name}?`, 'The program is deleted from the server. You can still read its conversations, but not continue them. Its login and settings are kept.', 'Remove', true)) return;
    try {
      await api.removeProgram(id);
      if (server && getPath(server.draft, 'assistants.chat') === command) server.set('assistants.chat', '');
    } catch (e: any) {
      toasts.show(`Couldn’t remove ${name}: ${e?.message || e}`, 5000, 'critical');
    }
    store.load();
    if (offers) look();
  };
  const running = job && !job.ended ? job : null;
  // Before they're looked for: those installed here.
  const rows: Row[] = offers?.map((o) => ({ ...o, offer: o })) ?? programs.found.flatMap((p) => (p.installed ? [{ id: p.installed.id, name: p.name, installed: p.installed.version }] : []));
  return (
    <div className="set-devices">
      {rows.map((r) => {
        const o = r.offer, has = r.installed, update = !!has && !!o && o.version !== has;
        const command = programs.found.find((p) => p.installed?.id === r.id)?.command ?? '';
        return (
          <Panel key={r.id} className="set-device set-program">
            <Icon icon={Bot} size="lg" />
            <div className="set-device-main">
              <div className="set-device-name"><b>{r.name}</b>{has ? <Badge tone="ok">Installed</Badge> : o?.elsewhere && <Badge>Already on the server</Badge>}</div>
              <div className="k-weak">{about(r)}</div>
              {o?.problem && !has && !o.elsewhere && <div className="k-weak">{o.problem}</div>}
              {job?.id === r.id && job.error && <p className="k-error" role="alert">{job.error}</p>}
            </div>
            <div className="set-device-actions">
              {o && !o.problem && !o.elsewhere && (!has || update) && running?.id !== r.id && (
                <Button size="sm" icon={Download} disabled={!!running || asking === r.id} aria-label={`${update ? 'Update' : 'Install'} ${r.name}`} onClick={() => setAsking(r.id)}>{update ? `Update to ${o.version}` : 'Install'}</Button>
              )}
              {has && running?.id !== r.id && <Button size="sm" variant="danger" aria-label={`Remove ${r.name}`} onClick={() => remove(r.id, r.name, command)}>Remove</Button>}
            </div>
            {asking === r.id && o && (
              <PasswordConfirm label={`Enter the WebDE password to install ${r.name}. The program will run with your permissions.`} onCancel={() => setAsking('')}
                onConfirm={async (pw) => {
                  await api.installProgram(o.id, o.version, pw);
                  begun.current = { id: o.id, update };
                  setAsking('');
                  store.load();
                }} />
            )}
            {running?.id === r.id && <Running job={running} />}
          </Panel>
        );
      })}
      {running && !rows.some((r) => r.id === running.id) && <Running job={running} />}
      {state.error && <p className="k-error" role="alert">{state.error}</p>}
      {(!offers || state.error) && (
        <div className="set-actions">
          <Button icon={Download} disabled={state.looking} onClick={look}>{state.looking ? 'Loading…' : rows.length ? 'Check for more programs and updates' : 'Show available programs'}</Button>
          <span className="k-weak">The list comes from agentclientprotocol.com.</span>
        </div>
      )}
    </div>
  );
}

interface Row { id: string; name: string; installed: string | null; offer?: ProgramOffer }

function about({ installed, offer: o }: Row) {
  if (!o) return `Version ${installed}`;
  const from = o.npm ? 'from npm' : o.size ? `${mb(o.size)} MB to download` : '';
  return (
    <>
      Version {installed ?? o.version}{o.by && `, by ${o.by}`}.{' '}
      {o.license && <>Licence: {o.license_url ? <a href={o.license_url} target="_blank" rel="noreferrer">{o.license}</a> : o.license}{from && `, ${from}`}.</>}
    </>
  );
}

function Running({ job }: { job: NonNullable<Programs['install']> }) {
  const words = {
    download: `Downloading ${job.name}`, unpack: `Unpacking ${job.name}`, npm: `npm is installing ${job.name}`,
    wait: `Waiting for ${job.name} to finish its current task`,
  }[job.step];
  const known = job.step === 'download' && !!job.size;
  return (
    <Progress label={words} value={known ? job.done / job.size! : null} detail={known ? `${mb(job.done)} of ${mb(job.size!)} MB` : undefined}>
      {job.step !== 'wait' && <Button size="sm" onClick={() => api.removeProgram(job.id).catch(() => {}).then(store.load)}>Cancel</Button>}
    </Progress>
  );
}
