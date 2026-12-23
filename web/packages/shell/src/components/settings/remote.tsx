// Settings → Remote access: setting Tailscale up step by step, other VPNs
// (NetworkManager's: server/vpn.rs), and the networks WebDE is served on
// (`networks`). Tailscale's state comes from
// the server (server/tailscale.rs), read again every few seconds while
// the section is open, so each step is ticked off as it's done, here or
// elsewhere.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, ExternalLink, FileUp, KeyRound, ShieldCheck } from 'lucide-react';
import { api, getPath, toasts, type NetworkInfo, type Networks, type TailscaleStatus, type VpnInfo } from '@webde/client';
import { Badge, Button, cls, Icon, Notice, Toggle } from '../../kit';
import { confirmDialog } from '../ui';
import { openSettings } from '../WebApps';
import { serverLines, serverToggle, useLabel } from './controls';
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
  const [list, setList] = useState<Networks | null>(null);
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

/** Whether a WireGuard file sends all of the server's traffic through the
 * VPN (`AllowedIPs` with 0.0.0.0/0 or ::/0). */
export function takesEverything(conf: string): boolean {
  return conf.split('\n').some((line) => {
    const [key, value = ''] = line.split('=');
    return key.trim().toLowerCase() === 'allowedips' && value.split(',').some((ip) => ['0.0.0.0/0', '::/0'].includes(ip.trim()));
  });
}

/** A file's name as a connection's: its interface's name (letters, digits,
 * - and _, up to 15). */
export const vpnName = (file: string) => file.replace(/\.conf$/i, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+/, '').slice(0, 15) || 'wg0';

const VPN_STATE: Record<string, string> = { activated: 'Connected', activating: 'Connecting…', deactivating: 'Disconnecting…' };

/** Settings → Remote access: NetworkManager's VPN connections. */
function VpnList() {
  const server = useLoaded().server;
  // Known once the settings are in: until then, nothing is asked.
  const on = !!server && getPath(server.info.effective, 'network_manager') !== false;
  const networks = useNetworks();
  const [data, setData] = useState<{ vpns: VpnInfo[] | null; error?: string } | null>(null);
  const [busy, setBusy] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const load = useCallback(() => api.vpns().then(setData, (e) => setData({ vpns: null, error: errorText(e) })), []);
  useEffect(() => {
    if (!on) return;
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [on, load]);
  if (!server) return <p className="k-weak">Loading…</p>;
  if (!on) return <p className="k-weak">WebDE leaves the server’s VPNs alone: “Manage VPNs” is off, under Advanced.</p>;
  if (!data) return <p className="k-weak">Loading…</p>;
  if (!data.vpns) return <p className="k-weak">{data.error}. A VPN connected another way still shows up under Networks once it’s connected.</p>;
  const here = networks?.here ?? null;
  const chosen = (getPath(server.draft, 'networks') as string[] | undefined) ?? [];

  const act = async (v: VpnInfo, what: () => Promise<unknown>, done: string) => {
    setBusy(v.uuid);
    try {
      await what();
      toasts.show(done);
    } catch (e) {
      toasts.show(`${v.name}: ${errorText(e)}`, 8000, 'critical');
    }
    setBusy('');
    load();
  };
  const cutsOff = (v: VpnInfo) => !!v.interface && v.interface === here;
  const disconnect = async (v: VpnInfo) => {
    if (cutsOff(v) && !(await confirmDialog(`Disconnect ${v.name}?`, 'This browser reaches WebDE through it, and loses its connection. Only another network or the server itself gets you back.', 'Disconnect', true))) return;
    act(v, () => api.connectVpn(v.uuid, false), `${v.name} disconnected.`);
  };
  const remove = async (v: VpnInfo) => {
    const also = cutsOff(v) ? ' This browser reaches WebDE through it, and loses its connection.' : '';
    if (!(await confirmDialog(`Remove ${v.name}?`, `NetworkManager forgets it, its keys included.${also}`, 'Remove', true))) return;
    act(v, () => api.removeVpn(v.uuid), `${v.name} removed.`);
  };
  const imported = async (f: File) => {
    const conf = await f.text();
    const name = vpnName(f.name);
    if (takesEverything(conf) && !(await confirmDialog(`Import ${name}?`,
      'Once connected, it sends all of the server’s traffic through the VPN. Browsers on the local network usually keep their connection; ones coming in over another VPN may lose theirs. It’s imported without connecting.', 'Import'))) return;
    try {
      await api.importVpn(name, conf);
      toasts.show(`Imported ${name}. Connect it when you’re ready.`);
    } catch (e) {
      toasts.show(`Couldn’t import it: ${errorText(e)}`, 8000, 'critical');
    }
    load();
  };
  const serve = (v: VpnInfo, yes: boolean) => server.set('networks', yes ? [...chosen, v.interface] : chosen.filter((n) => n !== v.interface));
  return (
    <div className="rs-networks">
      {data.vpns.length === 0 && <p className="k-weak">No VPN connections in NetworkManager yet. Import a WireGuard file, or add one in the server’s network settings.</p>}
      {data.vpns.map((v) => (
        <div key={v.uuid} className="rs-network rs-vpn">
          <div className="rs-network-text">
            <span><b>{v.name}</b>{v.state === 'activated' && <Badge tone="ok">connected</Badge>}{v.interface && v.interface === here && <Badge tone="accent">this browser</Badge>}</span>
            <span className="k-weak">
              {v.kind === 'wireguard' ? 'WireGuard' : 'VPN'}{v.interface ? `, ${v.interface}` : ''}
              {v.state && v.state !== 'activated' ? `, ${VPN_STATE[v.state] ?? v.state}` : ''}
            </span>
          </div>
          {v.interface && !server.info.locked.includes('networks') && (
            <span className="rs-vpn-serve">
              <span className="k-weak">Serve WebDE</span>
              <Toggle value={chosen.includes('*') || chosen.includes(v.interface)} disabled={chosen.includes('*')} label={`Serve WebDE on ${v.name}`} onChange={(yes) => serve(v, yes)} />
            </span>
          )}
          <div className="set-actions">
            {v.state === 'activated' || v.state === 'activating'
              ? <Button size="sm" disabled={busy === v.uuid} onClick={() => disconnect(v)}>Disconnect</Button>
              : <Button size="sm" disabled={busy === v.uuid} onClick={() => act(v, () => api.connectVpn(v.uuid, true), `${v.name} connected.`)}>{busy === v.uuid ? 'Connecting…' : 'Connect'}</Button>}
            <Button size="sm" variant="danger" disabled={busy === v.uuid} onClick={() => remove(v)}>Remove</Button>
          </div>
        </div>
      ))}
      <div className="set-actions rs-vpn-import">
        <Button icon={FileUp} onClick={() => file.current?.click()}>Import a WireGuard file…</Button>
        <input ref={file} type="file" accept=".conf" hidden aria-label="WireGuard file"
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) imported(f); }} />
      </div>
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

/** Settings → Remote access: whether this browser can tell it's really the
 * server it's talking to, and that nobody listens in. */
function Connection() {
  const list = useNetworks();
  if (!list) return <p className="k-weak">Loading…</p>;
  const kind = list.networks.find((n) => n.name === list.here)?.kind;
  // A VPN already checks who's at the other end, and encrypts.
  if ((list.certificate === 'self-signed' || list.certificate === 'none') && (kind === 'tailscale' || kind === 'wireguard')) {
    return <p className="k-weak">Private: it goes through {KIND[kind]}, which encrypts it and makes sure it’s your server.</p>;
  }
  switch (list.certificate) {
    case 'tailscale': return <p className="k-weak">Private, with a certificate browsers trust (Tailscale’s).</p>;
    case 'own': return <p className="k-weak">Encrypted, with your own certificate.</p>;
    case 'proxy': return <p className="k-weak">Through a proxy: its certificate is the one the browser sees.</p>;
    case 'local': return <p className="k-weak">This browser is on the server itself.</p>;
    case 'none': return (
      <Notice tone="critical" title="Not encrypted">
        Anyone on the network can see this session and take over your login. Turn HTTPS on under System, or use Tailscale (below).
      </Notice>
    );
    case 'self-signed': return (
      <Notice title="The browser can’t check that this is your server">
        WebDE made its certificate itself, which is why the browser warned you. Someone on the network could pose as your server behind the same warning. The Tailscale address (below) has a certificate browsers trust.
      </Notice>
    );
    default: return <p className="k-weak">This server doesn’t say.</p>;
  }
}

export const remote: SettingDef[] = [
  {
    id: 'remote.connection', section: 'remote', group: 'This browser', scope: 'none', layout: 'stacked', label: 'Connection',
    words: 'certificate https tls ssl encrypted encryption trusted warning secure security private self-signed', Control: Connection,
  },
  {
    id: 'remote.tailscale', section: 'remote', group: 'Tailscale', scope: 'none', layout: 'bare', label: 'Set up Tailscale',
    words: 'vpn tailnet magicdns certificate https remote away login operator', Control: TailscaleSetup,
  },
  {
    id: 'tailnet_users', section: 'remote', group: 'Tailscale', layout: 'stacked', label: 'Only these tailnet users',
    description: 'Browsers coming over Tailscale get in only as one of these, as Tailscale knows them (one per line, like name@github). They still log in. Empty: anyone on the tailnet.',
    words: 'allow allowlist whitelist restrict who people accounts whois login', ...serverLines('tailnet_users', 'name@github', 2),
  },
  {
    id: 'tailscale', section: 'remote', group: 'Tailscale', advanced: true, label: 'Use Tailscale',
    description: 'Its name for the server with a real certificate, and whose device each browser on the tailnet is. Off: WebDE never runs Tailscale’s command.',
    words: 'vpn tailnet', ...serverToggle('tailscale'),
  },
  {
    id: 'vpns', section: 'remote', group: 'VPNs', scope: 'none', layout: 'stacked', label: 'VPN connections',
    description: 'The server’s WireGuard and VPN connections, from NetworkManager. Serving WebDE on one is the same choice as under Networks.',
    words: 'wireguard openvpn vpn import conf connect disconnect networkmanager nmcli tunnel', Control: VpnList,
  },
  {
    id: 'network_manager', section: 'remote', group: 'VPNs', advanced: true, label: 'Manage VPNs',
    description: 'Lists and changes the server’s VPN connections through NetworkManager. Off: WebDE never runs nmcli.',
    words: 'networkmanager nmcli', ...serverToggle('network_manager'),
  },
  {
    id: 'networks', section: 'remote', group: 'Networks', scope: 'server', keys: ['networks'], layout: 'stacked', label: 'Serve WebDE on',
    description: 'Other devices reach WebDE through these networks, at the listen address’s port, as well as at the listen address. A VPN is followed as it connects and disconnects.',
    words: 'vpn wireguard tailscale interface lan network listen bind wg0 tailscale0', Control: NetworkChoice,
  },
];
