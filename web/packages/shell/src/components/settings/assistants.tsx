// Settings → Devices & sign-in → Assistants: which AI assistants may use
// WebDE (over MCP), and what of it. One at work: components/Assistant.tsx.

import { useCallback, useEffect, useState } from 'react';
import { Bot, Copy, Plus } from 'lucide-react';
import { api, getPath, toasts, type AssistantAddresses, type App, type AssistantInfo, type ChatPrograms, type PasswordSource } from '@webde/client';
import { Badge, Button, Icon, Notice, Panel, Select, Tabs, TextField } from '../../kit';
import { ago, PasswordConfirm } from '../login/Devices';
import { useInstalledApps } from '../monitor/data';
import { ask, confirmDialog } from '../ui';
import { serverNumber, serverProse, serverText, serverToggle } from './controls';
import type { SettingDef } from './model';
import { useLoaded } from './state';

/** Who's at work changes while the list is open: read again this often (ms). */
const RELOAD_EVERY = 5000;
/** A key that ends within this is said so (s): a week or two of notice. */
const ENDS_SOON = 14 * 86400;

const failed = (what: string) => (e: any) => toasts.show(`Couldn’t ${what}: ${e?.message || e}`, 5000, 'critical');
const day = (t: number) => new Date(t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });

interface Added { name: string; key: string; addresses: AssistantAddresses }

function Assistants() {
  const [list, setList] = useState<AssistantInfo[] | null>(null);
  const [password, setPassword] = useState<PasswordSource>('stored');
  const [error, setError] = useState('');
  const [added, setAdded] = useState<Added | null>(null);
  const server = useLoaded().server;
  const load = useCallback(() => api.assistants().then((r) => {
    setList(r.assistants);
    setPassword(r.password);
    setError('');
  }, (e) => setError(String(e?.message || e))), []);
  useEffect(() => {
    load();
    const t = setInterval(load, RELOAD_EVERY);
    return () => clearInterval(t);
  }, []);
  if (error) return <p className="k-error">{error}</p>;
  if (!list || !server) return <p className="k-weak">Loading…</p>;
  const on = !!getPath(server.info.effective, 'assistants.enabled');
  const wanted = !!getPath(server.draft, 'assistants.enabled');
  const days = Number(getPath(server.info.effective, 'assistants.expire_days'));
  return (
    <div className="set-devices">
      <Notice title="An assistant can do what you can">
        The apps it opens run as you, with all your files. Its own session keeps it out of your windows, but isn’t a sandbox.
        A web page or document it reads can also try to talk it into something, so add only assistants you trust.
      </Notice>
      {list.map((a) => <Row key={a.id} a={a} on={on} load={load} />)}
      {added ? <HowToConnect added={added} onDone={() => setAdded(null)} />
        : !on ? <p className="k-weak">{wanted ? 'Save the change above to add one.' : 'Switch it on above to add one.'}</p>
          : password === 'none' ? <p className="k-weak">Set a WebDE password first. Assistants can only be added once there is one.</p>
            : <Add days={days} onAdded={(r) => { setAdded(r); load(); }} />}
    </div>
  );
}

function Row({ a, on, load }: { a: AssistantInfo; on: boolean; load: () => void }) {
  const soon = a.expires - Date.now() / 1000 < ENDS_SOON;
  return (
    <Panel className="set-device set-assistant">
      <Icon icon={Bot} size="lg" />
      <div className="set-device-main">
        <div className="set-device-name"><b>{a.name}</b>{on && a.working && <Badge tone="accent">working now</Badge>}</div>
        <div className="k-weak">
          {a.used ? `Last used ${ago(a.used)}` : 'Never used'}. Added {day(a.created)}.{soon && ` Its key ends on ${day(a.expires)} unless it’s used.`}
        </div>
      </div>
      <div className="set-assistant-may">
        <span className="k-weak">May use</span>
        <Select size="sm" label={`What ${a.name} may use`} value={a.user_sessions ? 'mine' : 'own'} options={[['own', 'Its own sessions'], ['mine', 'Mine too, if I say yes']]}
          onChange={(v) => api.changeAssistant(a.id, { user_sessions: v === 'mine' }).catch(failed('change it')).then(load)} />
      </div>
      <div className="set-device-actions">
        <Button size="sm" onClick={async () => {
          const name = await ask('Rename assistant', a.name, 'Rename');
          if (name?.trim()) await api.changeAssistant(a.id, { name: name.trim() }).catch(failed('rename it')).then(load);
        }}>Rename</Button>
        <Button size="sm" variant="danger" onClick={async () => {
          if (await confirmDialog(`Remove “${a.name}”?`, 'Its key stops working at once. Its sessions and their apps keep running until you end them.', 'Remove', true)) {
            await api.removeAssistant(a.id).catch(failed('remove it')).then(load);
          }
        }}>Remove</Button>
      </div>
    </Panel>
  );
}

function Add({ days, onAdded }: { days: number; onAdded: (a: Added) => void }) {
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState(false);
  const called = name.trim() || 'Claude Code';
  return (
    <>
      <div className="set-add">
        <TextField className="set-grow" value={name} placeholder="Claude Code" aria-label="Assistant’s name" onChange={setName} onKeyDown={(e) => { if (e.key === 'Enter') setConfirm(true); }} />
        <Button variant="primary" icon={Plus} disabled={confirm} onClick={() => setConfirm(true)}>Add an assistant</Button>
      </div>
      {confirm && (
        <PasswordConfirm onCancel={() => setConfirm(false)}
          label={`Enter the WebDE password to add “${called}”. WebDE asks for it because an assistant stays logged in until you remove it, or until it goes unused for ${days === 1 ? 'a day' : `${days} days`}.`}
          onConfirm={async (pw) => {
            const r = await api.addAssistant(called, pw);
            onAdded(r);
          }} />
      )}
    </>
  );
}

/** What to run or paste where the assistant is: the only time its key is
 * shown. */
function HowToConnect({ added, onDone }: { added: Added; onDone: () => void }) {
  const [kind, setKind] = useState<'claude' | 'other'>('claude');
  const { here, there } = added.addresses;
  const header = `Bearer ${added.key}`;
  const text = kind === 'claude'
    ? `claude mcp add --transport http webde ${here} --header "Authorization: ${header}"`
    : JSON.stringify({ mcpServers: { webde: { type: 'http', url: here, headers: { Authorization: header } } } }, null, 2);
  return (
    <Panel className="set-connect">
      <div>
        <b>{added.name} is added</b>
        <p className="k-weak">{kind === 'claude' ? 'Run this in a terminal on the server.' : 'Most assistants take this in their list of MCP servers.'} The key in it is shown only now.</p>
      </div>
      <Tabs label="Assistant" value={kind} options={[{ value: 'claude', label: 'Claude Code' }, { value: 'other', label: 'Another assistant' }]} onChange={setKind} />
      <div className="set-command">
        <pre>{text}</pre>
        <Button icon={Copy} onClick={() => navigator.clipboard?.writeText(text).then(() => toasts.show('Copied.'), failed('copy it'))}>Copy</Button>
      </div>
      <p className="k-weak">
        {there.length
          ? <>If the assistant runs on another device, use <code>{there[0]}</code> as the address. That device has to trust WebDE’s certificate (Remote access can set up a real one).</>
          : 'WebDE only listens on the server itself. For an assistant on another device, set up Remote access first.'}
      </p>
      <div className="set-actions"><Button variant="primary" onClick={onDone}>Done</Button></div>
    </Panel>
  );
}

/** The choice that shows a field for a command of one's own. */
const OTHER = 'other';

/** The program the chat is with: one that's installed, or a command. */
function ChatWith() {
  const server = useLoaded().server;
  const [programs, setPrograms] = useState<ChatPrograms | null>(null);
  const [other, setOther] = useState(false);
  useEffect(() => { api.chatPrograms().then(setPrograms, failed('look for programs')); }, []);
  if (!server || !programs) return <p className="k-weak">Loading…</p>;
  const command = String(getPath(server.draft, 'assistants.chat') ?? '');
  const known = programs.found.some((p) => p.command === command);
  const own = other || (!!command && !known);
  const set = (v: string) => server.set('assistants.chat', v);
  return (
    <div className="set-chat">
      <Select label="Chat with" value={own ? OTHER : command} options={[['', 'Nothing (no chat)'], ...programs.found.map((p) => [p.command, p.name] as [string, string]), [OTHER, 'Another command…']]}
        onChange={(v) => { setOther(v === OTHER); if (v !== OTHER) set(v); }} />
      {own && <TextField value={command} placeholder="my-agent --acp" aria-label="Command that starts it" onCommit={(v) => set(v.trim())} />}
      {programs.missing.map((p) => <p key={p.name} className="k-weak">{p.name} is installed, but needs <code>{p.needs}</code> to chat here.</p>)}
      {!!command && !getPath(server.draft, 'assistants.enabled') && <p className="k-weak">Switch on “Let assistants use WebDE” above, too.</p>}
    </div>
  );
}

/** The kinds of app one can be chosen for (`assistants.apps`), and which apps
 * are offered for each: `is` goes by their categories. */
const KINDS: { key: string; label: string; is: (has: (category: string) => boolean) => boolean }[] = [
  { key: 'browser', label: 'Web browser', is: (has) => has('WebBrowser') },
  { key: 'email', label: 'Email', is: (has) => has('Email') },
  { key: 'files', label: 'File manager', is: (has) => has('FileManager') },
  { key: 'editor', label: 'Text editor', is: (has) => has('TextEditor') },
  { key: 'terminal', label: 'Terminal', is: (has) => has('TerminalEmulator') },
  { key: 'music', label: 'Music player', is: (has) => has('Music') || (has('Audio') && has('Player')) },
  { key: 'video', label: 'Video player', is: (has) => has('Video') || (has('AudioVideo') && has('Player') && !has('Audio')) },
  { key: 'pictures', label: 'Picture viewer', is: (has) => has('Photography') || (has('Graphics') && has('Viewer')) },
];

/** Which app an assistant opens, by kind. */
function AppChoices() {
  const apps = useInstalledApps();
  return <div className="set-kinds">{KINDS.map((k) => <AppChoice key={k.key} kind={k} apps={apps} />)}</div>;
}

function AppChoice({ kind, apps }: { kind: (typeof KINDS)[number]; apps: App[] }) {
  const server = useLoaded().server;
  // (Any app will do: not every one says what it's for.)
  const [all, setAll] = useState(false);
  if (!server) return null;
  const key = `assistants.apps.${kind.key}`;
  const chosen = String(getPath(server.draft, key) ?? '');
  const offered = apps.filter((a) => all || a.id === chosen || kind.is((c) => a.categories.includes(c))).sort((a, b) => a.name.localeCompare(b.name));
  const gone = !!chosen && apps.length > 0 && !offered.some((a) => a.id === chosen);
  const options: [string, string][] = [
    ['', 'No preference'],
    ...offered.map((a): [string, string] => [a.id, a.name]),
    ...(gone || (chosen && !apps.length) ? [[chosen, gone ? `${chosen} (not installed)` : chosen] as [string, string]] : []),
    // (An app's id is a file's name: it has no slash.)
    ...(all ? [] : [['/', 'Another app…'] as [string, string]]),
  ];
  return (
    <div className="set-kind">
      <span>{kind.label}</span>
      <Select value={chosen} label={kind.label} options={options} onChange={(v) => { if (v === '/') setAll(true); else server.set(key, v); }} />
    </div>
  );
}

const GROUP = 'Assistants';

export const assistants: SettingDef[] = [
  {
    id: 'assistants.enabled', section: 'devices', group: GROUP, label: 'Let assistants use WebDE',
    words: 'ai mcp claude agent bot automation model context protocol', ...serverToggle('assistants.enabled'),
  },
  {
    id: 'assistants', section: 'devices', group: GROUP, scope: 'account', layout: 'stacked', label: 'Your assistants',
    words: 'ai mcp claude agent bot key token add remove', Control: Assistants,
  },
  {
    id: 'assistants.instructions', section: 'devices', group: GROUP, layout: 'stacked', label: 'Instructions',
    description: 'What every assistant is told before anything you ask. Conversations that have begun keep to what they were told.',
    words: 'assistant ai chat mcp system prompt custom rules personality tone language', ...serverProse('assistants.instructions', 'Answer briefly. Save new files in ~/Projects.'),
  },
  {
    id: 'assistants.apps', section: 'devices', group: GROUP, scope: 'server', keys: KINDS.map((k) => `assistants.apps.${k.key}`), layout: 'stacked', label: 'Apps they should use',
    description: 'What an assistant opens when you ask for “some music” or “the browser”. Without a preference it picks one itself. Only assistants go by this.',
    words: 'ai mcp default preferred app browser email mail files editor terminal music video pictures photos player', Control: AppChoices,
  },
  {
    id: 'assistants.chat', section: 'devices', group: GROUP, scope: 'server', keys: ['assistants.chat'], label: 'Chat with',
    description: 'A program on the server that answers in WebDE’s own chat, with its own login and its own plan or key. It can read your files and run commands as you. It asks first by its own rules.',
    words: 'assistant ai chat talk agent acp claude code gemini opencode codex copilot goose', choices: ['Nothing (no chat)', 'Another command…'], Control: ChatWith,
  },
  {
    id: 'assistants.chat_folder', section: 'devices', group: GROUP, label: 'Folder the chat starts in', description: 'Where it looks for files first. Conversations keep the one they began in.',
    words: 'assistant ai chat directory path documents', ...serverText('assistants.chat_folder', '~/Documents'),
  },
  {
    id: 'assistants.wait_secs', section: 'devices', group: GROUP, label: 'Wait for you (seconds)',
    description: 'After you click or type where an assistant works, it waits until you’ve been still this long. 0: it doesn’t wait.',
    words: 'assistant ai mcp pause still idle', ...serverNumber('assistants.wait_secs', 0, 60, 5),
  },
  {
    id: 'assistants.expire_days', section: 'devices', group: GROUP, label: 'Forget unused assistants after (days)',
    description: 'An assistant that goes unused this long has to be added again.',
    words: 'assistant ai mcp key expire token', ...serverNumber('assistants.expire_days', 1, 365, 90),
  },
];
