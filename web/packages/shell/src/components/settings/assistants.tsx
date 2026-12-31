// Settings → Assistants: which AI assistants may use
// WebDE (over MCP), and what of it. One at work: components/Assistant.tsx.

import { useCallback, useEffect, useState } from 'react';
import { Bot, Copy, Plus } from 'lucide-react';
import { api, getPath, toasts, type AssistantAddresses, type App, type AssistantInfo, type PasswordSource } from '@webde/client';
import { Badge, Button, Icon, Notice, Panel, Select, Tabs, TextField } from '@webde/kit';
import { ago, PasswordConfirm } from '../login/Devices';
import { useInstalledApps } from '../monitor/data';
import { ask, confirmDialog } from '../ui';
import { ChatPrograms, ChatWith } from './chatPrograms';
import { serverNumber, serverProse, serverText, serverToggle } from './controls';
import { useKept } from './kept';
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
  const [list, setList] = useKept<AssistantInfo[] | null>('assistants', null);
  const [password, setPassword] = useKept<PasswordSource>('password', 'stored');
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
      <Notice title="Assistants have the same access as you">
        The apps an assistant opens can access all your files. An assistant works in its own session, away from your windows, but that session isn’t a sandbox.
        Web pages and documents that it reads can also try to mislead it. Only add assistants that you trust.
      </Notice>
      {list.map((a) => <Row key={a.id} a={a} on={on} load={load} />)}
      {added ? <HowToConnect added={added} onDone={() => setAdded(null)} />
        : !on ? <p className="k-weak">{wanted ? 'Save your changes to add an assistant.' : 'To add an assistant, turn on Let assistants use WebDE.'}</p>
          : password === 'none' ? <p className="k-weak">To add an assistant, first set a WebDE password under Devices & login.</p>
            : <Add days={days} onAdded={(r) => { setAdded(r); load(); }} />}
    </div>
  );
}

function Row({ a, on, load }: { a: AssistantInfo; on: boolean; load: () => void }) {
  const soon = a.expires - Date.now() / 1000 < ENDS_SOON;
  return (
    <div className="set-device set-assistant">
      <Icon icon={Bot} size="lg" />
      <div className="set-device-main">
        <div className="set-device-name"><span>{a.name}</span>{on && a.working && <Badge tone="accent">Working</Badge>}</div>
        <div className="k-weak">
          {a.used ? `Last used ${ago(a.used)}` : 'Never used'}. Added {day(a.created)}.{soon && ` Expires on ${day(a.expires)} unless it’s used before then.`}
        </div>
      </div>
      <div className="set-assistant-may">
        <span className="k-weak">Can use</span>
        <Select size="sm" label={`Sessions ${a.name} can use`} value={a.user_sessions ? 'mine' : 'own'} options={[['own', 'Its own sessions'], ['mine', 'My sessions too, after asking']]}
          onChange={(v) => api.changeAssistant(a.id, { user_sessions: v === 'mine' }).catch(failed('change the assistant')).then(load)} />
      </div>
      <div className="set-device-actions">
        <Button size="sm" onClick={async () => {
          const name = await ask('Rename assistant', a.name, 'Rename');
          if (name?.trim()) await api.changeAssistant(a.id, { name: name.trim() }).catch(failed('rename the assistant')).then(load);
        }}>Rename</Button>
        <Button size="sm" variant="danger" onClick={async () => {
          if (await confirmDialog(`Remove “${a.name}”?`, 'The assistant loses access immediately. Its sessions and their apps keep running until you end them.', 'Remove', true)) {
            await api.removeAssistant(a.id).catch(failed('remove the assistant')).then(load);
          }
        }}>Remove</Button>
      </div>
    </div>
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
          label={`Enter the WebDE password to add “${called}”. The assistant stays logged in until you remove it, or until it hasn’t been used for ${days === 1 ? 'a day' : `${days} days`}.`}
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
        <b>Connect {added.name}</b>
        <p className="k-weak">{kind === 'claude' ? 'Run this command in a terminal on the server.' : 'Add this to the assistant’s list of MCP servers.'} It contains a key that is only shown once.</p>
      </div>
      <Tabs label="Assistant" value={kind} options={[{ value: 'claude', label: 'Claude Code' }, { value: 'other', label: 'Another assistant' }]} onChange={setKind} />
      <div className="set-command">
        <pre>{text}</pre>
        <Button icon={Copy} onClick={() => navigator.clipboard?.writeText(text).then(() => toasts.show('Copied to the clipboard.'), failed('copy the text'))}>Copy</Button>
      </div>
      <p className="k-weak">
        {there.length
          ? <>If the assistant runs on another device, use the address <code>{there[0]}</code>. That device must trust WebDE’s certificate. You can set up a trusted certificate under Remote access.</>
          : 'WebDE is only available on the server itself. To use an assistant on another device, first set up Remote access.'}
      </p>
      <div className="set-actions"><Button variant="primary" onClick={onDone}>Done</Button></div>
    </Panel>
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

export const assistants: SettingDef[] = [
  {
    id: 'assistants.enabled', section: 'assistants', group: 'Access', label: 'Let assistants use WebDE',
    words: 'ai mcp claude agent bot automation model context protocol', ...serverToggle('assistants.enabled'),
  },
  {
    id: 'assistants', section: 'assistants', group: 'Added assistants', scope: 'account', layout: 'stacked', label: 'Added assistants',
    words: 'ai mcp claude agent bot key token add remove', Control: Assistants,
  },
  {
    id: 'assistants.instructions', section: 'assistants', group: 'Guidance', layout: 'stacked', label: 'Instructions',
    description: 'Every assistant receives these instructions at the start of a conversation. Existing conversations keep the instructions they started with.',
    words: 'assistant ai chat mcp system prompt custom rules personality tone language', ...serverProse('assistants.instructions', 'Answer briefly. Save new files in ~/Projects.'),
  },
  {
    id: 'assistants.apps', section: 'assistants', group: 'Guidance', scope: 'server', keys: KINDS.map((k) => `assistants.apps.${k.key}`), layout: 'stacked', label: 'Preferred apps',
    description: 'The apps an assistant opens for each kind of task. With no preference, the assistant chooses. This doesn’t change your own default apps.',
    words: 'ai mcp default preferred app browser email mail files editor terminal music video pictures photos player', Control: AppChoices,
  },
  {
    id: 'assistants.chat', section: 'assistants', group: 'Chat', scope: 'server', keys: ['assistants.chat'], label: 'Chat program',
    description: 'The program that answers in WebDE’s chat. It runs on the server with your permissions, so it can read your files and run commands. It uses its own login, and its own rules for when to ask first.',
    words: 'assistant ai chat talk agent acp claude code gemini opencode codex copilot goose', choices: ['None', 'Another command…'], Control: ChatWith,
  },
  {
    id: 'assistants.programs', section: 'assistants', group: 'Chat', scope: 'account', layout: 'stacked', label: 'Install chat programs',
    description: 'WebDE can install common chat programs for you. They’re made by other companies, have their own terms and aren’t part of WebDE.',
    words: 'assistant ai chat install download update remove adapter acp claude code codex copilot gemini goose opencode', Control: ChatPrograms,
  },
  {
    id: 'assistants.chat_folder', section: 'assistants', group: 'Chat', label: 'Chat folder', description: 'The folder where new conversations start. Existing conversations keep their folder.',
    words: 'assistant ai chat directory path documents', ...serverText('assistants.chat_folder', '~/Documents'),
  },
  {
    id: 'assistants.wait_secs', section: 'assistants', group: 'Added assistants', advanced: true, label: 'Pause while you work',
    description: 'When you click or type in a session that an assistant is using, it waits until you’ve been inactive for this long. Set to 0 for no waiting.',
    words: 'assistant ai mcp pause still idle', ...serverNumber('assistants.wait_secs', 0, 60, 5, 'seconds'),
  },
  {
    id: 'assistants.expire_days', section: 'assistants', group: 'Added assistants', advanced: true, label: 'Remove unused assistants after',
    description: 'An assistant that isn’t used for this long must be added again.',
    words: 'assistant ai mcp key expire token', ...serverNumber('assistants.expire_days', 1, 365, 90, 'days'),
  },
];
