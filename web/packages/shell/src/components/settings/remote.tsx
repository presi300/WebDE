// Settings → Remote access: setting Tailscale up step by step, and the
// networks WebDE is served on (`networks`). Tailscale's state comes from
// the server (server/tailscale.rs), read again every few seconds while
// the section is open, so each step is ticked off as it's done, here or
// elsewhere.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Check, Copy, ExternalLink, KeyRound, ShieldCheck } from 'lucide-react';
import { api, getPath, toasts, type NetworkInfo, type TailscaleStatus } from '@webde/client';
import { Badge, Button, cls, Icon, Toggle } from '../../kit';
import { confirmDialog } from '../ui';
import { openSettings } from '../WebApps';
import { serverToggle, useLabel } from './controls';
import type { SettingDef } from './model';
import { useLoaded, useServer } from './state';

/** How often Tailscale's state is read while the section is open. */
const POLL_MS = 3000;
const ADMIN = 'https://login.tailscale.com/admin';
/** What each kind of network is, as people know it. */
const KIND: Record<NetworkInfo['kind'], string> = { tailscale: 'Tailscale', wireguard: 'WireGuard', network: 'Network', virtual: 'Virtual (containers, VMs)' };
const ORDER: NetworkInfo['kind'][] = ['tailscale', 'wireguard', 'network', 'virtual'];

function useTailscale() {
  const [status, setStatus] = useState<TailscaleStatus | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => api.tailscale().then((s) => { setStatus(s); setError(''); }, (e) => setError(String(e?.message || e))), []);
  useEffect(() => {
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  return { status, error, load };
}

function useNetworks() {
  const [list, setList] = useState<{ networks: NetworkInfo[]; here: string | null; listen: boolean } | null>(null);
  useEffect(() => {
    const load = () => api.networks().then(setList, () => {});
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, []);
  return list;
}

const errorText = (e: unknown) => String((e as Error)?.message || e);

interface Step {
  title: string;
  done: boolean;
  /** One line once it's done. */
  summary?: ReactNode;
  /** What to do, while it's the step to do. */
  body?: ReactNode;
}

/** The steps, one after another: done ones ticked with a line saying
 * how, the first one not done open with what to do, the rest waiting. */
function Steps({ steps }: { steps: Step[] }) {
  const current = steps.findIndex((s) => !s.done);
  return (
    <ol className="rs-steps">
      {steps.map((s, i) => {
        const state = s.done ? 'done' : i === current ? 'current' : 'later';
        return (
          <li key={s.title} className={cls('rs-step', `rs-${state}`)} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="rs-marker" role="img" aria-label={s.done ? 'Done:' : `Step ${i + 1}:`}>{s.done ? <Icon icon={Check} size={14} /> : i + 1}</span>
            <div className="rs-step-text">
              <div className="rs-step-title">{s.title}</div>
              {s.done && s.summary && <div className="rs-step-summary">{s.summary}</div>}
              {state === 'current' && s.body && <div className="rs-step-body">{s.body}</div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** A command to type on the server. */
const Cmd = ({ children, block }: { children: string; block?: boolean }) => <code className={cls('rs-cmd', block && 'rs-cmd-block')}>{children}</code>;

function Allow({ status, reload }: { status: TailscaleStatus; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const allow = async () => {
    setBusy(true);
    setError('');
    try {
      await api.allowTailscale();
      reload();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  return (
    <>
      <p>WebDE logs the server in and gets its certificate through Tailscale, which only lets its operator do that. Allowing it asks for an administrator’s password.</p>
      <div className="set-actions"><Button variant="primary" icon={ShieldCheck} disabled={busy} onClick={allow}>{busy ? 'Waiting for the password…' : 'Allow'}</Button></div>
      {error && <p className="k-error">{error}</p>}
      <p className="k-weak">Or in a terminal on the server:</p>
      <Cmd block>{`sudo tailscale set --operator=${status.user}`}</Cmd>
      <p className="k-weak">Or on NixOS, in the system’s configuration:</p>
      <Cmd block>{`services.tailscale.extraSetFlags = [ "--operator=${status.user}" ];`}</Cmd>
    </>
  );
}

function LogIn({ status, reload }: { status: TailscaleStatus; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (status.state === 'needsmachineauth') {
    return (
      <>
        <p>The tailnet needs an admin to approve new machines. Approve the server in Tailscale’s admin console.</p>
        <div className="set-actions"><a className="k-btn k-btn-primary" href={`${ADMIN}/machines`} target="_blank" rel="noreferrer"><Icon icon={ExternalLink} size="sm" /><span className="k-btn-label">Open the machines list</span></a></div>
      </>
    );
  }
  if (status.state === 'stopped') {
    return <p>Tailscale is turned off on the server. Turn it on there with <Cmd>tailscale up</Cmd>.</p>;
  }
  const login = async () => {
    // Opened now, while it's the click's: browsers block a tab opened later.
    const tab = window.open('', '_blank');
    setBusy(true);
    setError('');
    try {
      const { url } = await api.tailscaleLogin();
      if (url && tab) tab.location.href = url;
      else tab?.close();
      reload();
    } catch (e) {
      tab?.close();
      setError(errorText(e));
    }
    setBusy(false);
  };
  return (
    <>
      <p>Log in with the account your other devices use. Tailscale’s login page opens in a new tab; this step is ticked once you’re through.</p>
      <div className="set-actions"><Button variant="primary" icon={KeyRound} disabled={busy} onClick={login}>{busy ? 'Opening…' : 'Log in'}</Button></div>
      {error && <p className="k-error">{error}</p>}
    </>
  );
}

function certSummary(s: TailscaleStatus): ReactNode {
  switch (s.cert) {
    case 'ok': return <>A certificate for <b>{s.name}</b>, renewed by itself</>;
    case 'getting': return 'Getting the certificate (a minute or two)…';
    case 'failed': return <span className="k-error">The certificate couldn’t be had: {s.cert_error || 'see WebDE’s log'}. WebDE tries again within the hour.</span>;
    default: return 'On';
  }
}

function Serve({ iface, here }: { iface: string | null; here: string | null }) {
  const s = useServer();
  const locked = s.info.locked.includes('networks');
  const draft = (getPath(s.draft, 'networks') as string[] | undefined) ?? [];
  if (!iface) return <p>The server has no Tailscale network yet. It shows up once Tailscale is connected.</p>;
  if (locked) return <p>The system sets the networks WebDE is served on. Add <Cmd>{iface}</Cmd> there (<Cmd>networks</Cmd> in the NixOS module).</p>;
  const pending = draft.includes(iface) || draft.includes('*');
  return (
    <>
      <p>WebDE answers on Tailscale’s network too, at the same port, as well as where it listens now.{here && ' This browser keeps its connection.'}</p>
      {pending
        ? <p><b>Save</b> (at the bottom) to start serving on {iface}.</p>
        : <div className="set-actions"><Button variant="primary" onClick={() => s.set('networks', [...draft, iface])}>Serve on Tailscale</Button></div>}
    </>
  );
}

function Ready({ status }: { status: TailscaleStatus }) {
  const address = `https://${status.served[0] || status.name}${location.port ? `:${location.port}` : ''}`;
  const copy = () => navigator.clipboard?.writeText(address).then(() => toasts.show('Copied.'), () => toasts.show('Couldn’t copy it.', 5000, 'critical'));
  return (
    <div className="rs-ready">
      <p>Open WebDE from any device in your tailnet at</p>
      <div className="link-row">
        <code className="grow rs-address">{address}</code>
        <Button size="sm" icon={Copy} onClick={copy}>Copy</Button>
      </div>
      <p className="k-weak">A device still logs in once, with a link or a pairing code from a device that’s logged in.</p>
      <div className="set-actions"><Button onClick={() => openSettings(undefined, 'devices.add')}>Add a device</Button></div>
    </div>
  );
}

/** Settings → Remote access: Tailscale, step by step. */
function TailscaleSetup() {
  const { status, error, load } = useTailscale();
  const networks = useNetworks();
  // Not a system setting itself, so shown before they're loaded.
  const s = useLoaded().server;
  if (error) return <p className="k-error">{error}</p>;
  if (!status || !s) return <p className="k-weak">Checking Tailscale…</p>;
  if (status.state === 'off') return <p className="k-weak">WebDE leaves Tailscale alone: “Use Tailscale” is off, under Advanced.</p>;

  const installed = status.state !== 'missing';
  const running = installed && status.state !== 'down';
  const inside = running && ['running', 'starting'].includes(status.state);
  const iface = networks?.networks.find((n) => n.kind === 'tailscale')?.name ?? null;
  const saved = (getPath(s.info.effective, 'networks') as string[] | undefined) ?? [];
  const served = status.served.length > 0 || !!networks?.listen || saved.includes('*') || (!!iface && saved.includes(iface));

  const steps: Step[] = [
    {
      title: 'Install Tailscale on the server', done: installed, summary: status.version && `Version ${status.version.split('-')[0]}`,
      body: <>
        <p>On NixOS, add this to the system’s configuration and rebuild:</p>
        <Cmd block>services.tailscale.enable = true;</Cmd>
        <p>Elsewhere, follow <a href="https://tailscale.com/download/linux" target="_blank" rel="noreferrer">Tailscale’s instructions for Linux</a>.</p>
        <p className="k-weak">This page notices once it’s installed.</p>
      </>,
    },
    {
      title: 'Start Tailscale', done: running, summary: 'Running',
      body: <>
        <p>Tailscale is installed but isn’t running on the server. Start it:</p>
        <Cmd block>sudo systemctl enable --now tailscaled</Cmd>
        {status.error && <p className="k-weak">Tailscale says: {status.error}</p>}
      </>,
    },
    { title: 'Let WebDE manage Tailscale', done: running && status.operator, summary: `Allowed for ${status.user}`, body: <Allow status={status} reload={load} /> },
    { title: 'Log the server in', done: inside, summary: status.tailnet ? `In the tailnet ${status.tailnet}` : 'Logged in', body: <LogIn status={status} reload={load} /> },
    {
      title: 'Turn on HTTPS certificates', done: inside && status.https && status.magic_dns, summary: certSummary(status),
      body: <>
        <p>In Tailscale’s admin console, under DNS, turn on <b>MagicDNS</b> and <b>HTTPS Certificates</b>. WebDE then gets a real certificate for {status.name ? <b>{status.name}</b> : 'the server’s name'}: browsers don’t warn about it, and passkeys work.</p>
        <div className="set-actions"><a className="k-btn k-btn-primary" href={`${ADMIN}/dns`} target="_blank" rel="noreferrer"><Icon icon={ExternalLink} size="sm" /><span className="k-btn-label">Open the DNS settings</span></a></div>
        <p className="k-weak">The name goes into the public log every certificate is listed in; nothing else about the server does.</p>
      </>,
    },
    { title: 'Serve WebDE on Tailscale', done: inside && served, summary: iface ? `On ${iface}` : 'On every network', body: <Serve iface={iface} here={networks?.here ?? null} /> },
  ];
  return (
    <div className="rs-setup">
      <Steps steps={steps} />
      {steps.every((x) => x.done) && <Ready status={status} />}
    </div>
  );
}

/** Settings → Remote access: the networks WebDE is served on. */
function NetworkChoice() {
  const s = useServer();
  const label = useLabel();
  const list = useNetworks();
  if (!list) return <p className="k-weak">Loading…</p>;
  if (list.listen) return <p className="k-weak">WebDE listens on every address (the listen address in System), so every network reaches it.</p>;
  const chosen = (getPath(s.draft, 'networks') as string[] | undefined) ?? [];
  const every = chosen.includes('*');
  const known = new Set(list.networks.map((n) => n.name));
  // Chosen but not connected now (a VPN that's down): kept, and shown.
  const gone = chosen.filter((n) => n !== '*' && !known.has(n)).map((name): NetworkInfo => ({ name, addrs: [], kind: 'network' }));
  const shown = [...list.networks].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind)).concat(gone);

  const set = async (name: string, on: boolean) => {
    const off = !on && (name === list.here || (name === '*' && !!list.here && !chosen.includes(list.here)));
    if (off && !(await confirmDialog(`Stop serving WebDE on ${name === '*' ? 'every network' : name}?`,
      'This browser reaches WebDE through it. Once saved, this page loses its connection, and only another network or the server itself gets you back.', 'Stop serving', true))) return;
    s.set('networks', on ? [...chosen.filter((n) => n !== name), name] : chosen.filter((n) => n !== name));
  };
  return (
    <div className="rs-networks">
      <div className="rs-network">
        <div className="rs-network-text"><b>Every network</b><span className="k-weak">Whatever connects later too</span></div>
        <Toggle value={every} label={`${label}: every network`} onChange={(v) => set('*', v)} />
      </div>
      {shown.map((n) => (
        <div key={n.name} className="rs-network">
          <div className="rs-network-text">
            <span><b>{n.name}</b>{n.name === list.here && <Badge tone="accent">this browser</Badge>}</span>
            <span className="k-weak">{KIND[n.kind]}{n.addrs.length ? `, ${n.addrs.join(', ')}` : ', not connected now'}</span>
          </div>
          <Toggle value={every || chosen.includes(n.name)} disabled={every} label={`${label}: ${n.name}`} onChange={(v) => set(n.name, v)} />
        </div>
      ))}
    </div>
  );
}

export const remote: SettingDef[] = [
  {
    id: 'remote.tailscale', section: 'remote', group: 'Tailscale', scope: 'none', layout: 'bare', label: 'Set up Tailscale',
    words: 'vpn tailnet magicdns certificate https remote away login operator', Control: TailscaleSetup,
  },
  {
    id: 'tailscale', section: 'remote', group: 'Tailscale', advanced: true, label: 'Use Tailscale',
    description: 'Its name for the server with a real certificate, and whose device each browser on the tailnet is. Off: WebDE never runs Tailscale’s command.',
    words: 'vpn tailnet', ...serverToggle('tailscale'),
  },
  {
    id: 'networks', section: 'remote', group: 'Networks', scope: 'server', keys: ['networks'], layout: 'stacked', label: 'Serve WebDE on',
    description: 'Other devices reach WebDE through these networks, at the listen address’s port, as well as at the listen address. A VPN is followed as it connects and disconnects.',
    words: 'vpn wireguard tailscale interface lan network listen bind wg0 tailscale0', Control: NetworkChoice,
  },
];
