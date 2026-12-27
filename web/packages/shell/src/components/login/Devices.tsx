// Logged-in browsers: Settings → Devices & login, and the screens for
// choosing the first password and for a browser that isn't paired. (One that
// is, but locked: Login.tsx.)

import { useEffect, useState } from 'react';
import { relayName } from '../Slowdown';
import { Copy, KeyRound, Link, LogIn, Plus, RotateCw } from 'lucide-react';
import { api, Emitter, PasswordError, type DeviceInfo, type DeviceLink, type LoginOption, type LoginService, type Me, type PasswordSource, toasts } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Badge, Button, MessageCard, Panel, Select, TextField } from '@webde/kit';
import { confirmDialog } from '../ui';

const KIND: Record<DeviceInfo['kind'], string> = {
  local: 'On the server',
  kiosk: 'The kiosk',
  device: 'Paired device',
  ticket: 'Logged in through a login service',
};

/** Lock times to choose from (seconds). */
const LOCK_TIMES: [number, string][] = [
  [300, '5 minutes'], [600, '10 minutes'], [1800, '30 minutes'], [3600, '1 hour'], [4 * 3600, '4 hours'], [12 * 3600, '12 hours'],
  [86400, '1 day'], [3 * 86400, '3 days'], [7 * 86400, '1 week'], [14 * 86400, '2 weeks'], [30 * 86400, '30 days'], [90 * 86400, '90 days'],
];

function duration(secs: number) {
  const known = LOCK_TIMES.find(([s]) => s === secs);
  if (known) return known[1];
  if (secs % 86400 === 0) return `${secs / 86400} days`;
  if (secs % 3600 === 0) return `${secs / 3600} hours`;
  return `${Math.round(secs / 60)} minutes`;
}

const errorText = (e: any) => String(e?.message || e);

function until(t: number) {
  const h = (t - Date.now() / 1000) / 3600;
  if (h < 1) return 'in under an hour';
  if (h < 48) return `in ${Math.round(h)} hours`;
  return new Date(t * 1000).toLocaleDateString();
}

export function ago(t: number) {
  const s = Date.now() / 1000 - t;
  if (s < 120) return 'just now';
  if (s < 7200) return `${Math.round(s / 60)} minutes ago`;
  if (s < 2 * 86400) return `${Math.round(s / 3600)} hours ago`;
  return new Date(t * 1000).toLocaleDateString();
}

/** The logged-in browsers, login services and password state, shared by
 * Settings' rows about them. */
const store = new (class extends Emitter {
  list: DeviceInfo[] | null = null;
  services: LoginService[] = [];
  links = true;
  password: PasswordSource = 'stored';
  error = '';
  private loading = false;
  load = () => {
    this.loading = true;
    return api.devices().then((r) => {
      this.list = r.devices;
      this.services = r.services || [];
      this.links = r.device_links !== false;
      this.password = r.password;
      this.error = '';
    }, (e) => { this.error = errorText(e); }).finally(() => { this.loading = false; this.changed(); });
  };
  /** Loaded, once per Settings window (the list is read again when it's
   * opened). */
  use() {
    useEmitter(this);
    useEffect(() => { if (!this.loading) this.load(); }, []);
    return this;
  }
})();

/** What's known about a device, a line for each: how it logged in, when it
 * was used, when it locks, and its place on Tailscale. */
function about(d: DeviceInfo, service: string): string[] {
  const how = d.kind === 'ticket' ? `Logged in as ${d.user || 'an unknown user'} through ${service}${d.method ? ` (${d.method})` : ''}` : KIND[d.kind];
  const use = [`Last used ${ago(d.last_seen)}`];
  if (d.open > 0) use.push(d.open > 1 ? `${d.open} sessions open` : '1 session open');
  if (d.expires > 0) use.push(`logged out ${until(d.expires)}`);
  if (d.lock_after > 0) use.push(`locks after ${duration(d.lock_after)}${d.kind === 'kiosk' ? ' and each time it starts' : ''}`);
  return [
    d.browser && d.browser !== d.name ? `${how}, ${d.browser}` : how,
    use.join(', '),
    ...(d.tailnet ? [`On Tailscale as ${d.tailnet.device} (${d.tailnet.user})${d.tailnet.relay ? `, relayed through ${relayName(d.tailnet.relay)}` : ''}`] : []),
  ];
}

/** Settings → Devices & login: the logged-in browsers. */
export function DeviceList() {
  const { list, services, error, load } = store.use();
  /** The one being edited. */
  const [editing, setEditing] = useState('');
  const serviceName = (id?: string) => services.find((s) => s.id === id)?.name || 'a login service';

  const remove = async (d: DeviceInfo) => {
    const again = d.kind === 'ticket' ? 'You need to log in there again to use WebDE.' : 'The device needs a new link or code to use WebDE again.';
    const ok = d.current
      ? await confirmDialog('Log out this browser?', again, 'Log out', true)
      : await confirmDialog(`Log out “${d.name}”?`, `${again}${d.open ? ' Its sessions close there but keep running on the server.' : ''}`, 'Log out', true);
    if (!ok) return;
    try {
      await api.removeDevice(d.id);
    } catch (e: any) {
      toasts.show(`Couldn’t log out the device: ${e.message || e}`, 5000, 'critical');
      return;
    }
    if (d.current) location.reload();
    else load();
  };

  if (error) return <p className="k-error">{error}</p>;
  if (!list) return <p className="k-weak">Loading…</p>;
  return (
    <div className="set-devices">
      {list.map((d) => (
        <div key={d.id} className="set-device">
          <div className="set-device-main">
            <div className="set-device-name"><span>{d.name}</span>{d.current && <Badge tone="accent">This browser</Badge>}{d.state === 'locked' && <Badge tone="warning">Locked</Badge>}</div>
            {about(d, serviceName(d.service)).map((line) => <div key={line} className="k-weak">{line}</div>)}
          </div>
          <div className="set-device-actions">
            <Button size="sm" aria-label={`Edit ${d.name}`} aria-expanded={editing === d.id} onClick={() => setEditing(editing === d.id ? '' : d.id)}>Edit</Button>
            <Button size="sm" variant="danger" aria-label={`Log out ${d.name}`} onClick={() => remove(d)}>Log out</Button>
          </div>
          {editing === d.id && <EditDevice d={d} onClose={() => setEditing('')} onChange={load} />}
        </div>
      ))}
    </div>
  );
}

/** A device's name, and when it locks: that takes the password. */
function EditDevice({ d, onClose, onChange }: { d: DeviceInfo; onClose: () => void; onChange: () => void }) {
  const [name, setName] = useState(d.name);
  const [lock, setLock] = useState(d.lock_after);
  const [error, setError] = useState('');
  const save = async (password?: string) => {
    if (password !== undefined) await api.setLockAfter(d.id, lock, password);
    if (name.trim() && name.trim() !== d.name) await api.renameDevice(d.id, name.trim());
    onChange();
    onClose();
  };
  const rename = () => save().catch((e) => setError(`Couldn’t rename the device: ${errorText(e)}`));
  const times = LOCK_TIMES.some(([s]) => s === d.lock_after) ? LOCK_TIMES : [[d.lock_after, duration(d.lock_after)] as [number, string], ...LOCK_TIMES];
  return (
    <div className="set-device-edit" role="group" aria-label={`Edit ${d.name}`}>
      <div className="set-device-field">
        <span>Name</span>
        <TextField value={name} autoFocus aria-label="Name" onChange={setName} onKeyDown={(e) => { if (e.key === 'Enter' && lock === d.lock_after) rename(); }} />
      </div>
      {d.lock_after > 0 && (
        <div className="set-device-field">
          <span>Lock when unused for</span>
          <Select label="Lock when unused for" value={String(lock)} options={times.map(([s, label]) => [String(s), label] as const)} onChange={(v) => setLock(Number(v))} />
        </div>
      )}
      {lock !== d.lock_after
        ? <PasswordConfirm label="Enter the WebDE password to change when this device locks." onCancel={onClose} onConfirm={save} />
        : <div className="set-actions"><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!name.trim()} onClick={rename}>Save</Button></div>}
      {error && <p className="k-error" role="alert">{error}</p>}
    </div>
  );
}

/** Settings → Devices & login: making a link for another device. */
export function AddDevicePanel() {
  const { links, password, load } = store.use();
  if (!links) return <p className="k-weak">Login links for other devices are turned off (<code>device_links</code> in config.toml). Other devices can log in through a login service.</p>;
  if (password === 'none') return <p className="k-weak">To add other devices, first set a WebDE password under Password and services.</p>;
  return <AddDevice onAdded={load} />;
}

/** Settings → Devices & login: the password. */
export function PasswordPanel() {
  const { password, load } = store.use();
  return <PasswordSection source={password} onChange={load} />;
}

/** Settings → Devices & login: login services. */
export function LoginServicesPanel() {
  const { services, load } = store.use();
  return <LoginServices services={services} onChange={load} />;
}

/** A password field with OK and Cancel, for changes that need it. */
export function PasswordConfirm({ label, onConfirm, onCancel }: { label: string; onConfirm: (pw: string) => Promise<void>; onCancel: () => void }) {
  const [pw, setPw] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      await onConfirm(pw);
    } catch (e) {
      if (e instanceof PasswordError && e.unpaired) location.reload();
      setError(errorText(e) + (e instanceof PasswordError && e.left !== undefined ? ` ${e.left} ${e.left === 1 ? 'try' : 'tries'} left before this device is logged out.` : ''));
    }
    setBusy(false);
  };
  return (
    <form className="password-confirm" onSubmit={(e) => { e.preventDefault(); go(); }}>
      <div className="k-weak">{label}</div>
      <div className="password-row">
        <TextField type="password" className="set-grow" value={pw} autoFocus autoComplete="current-password" aria-label="Password" invalid={!!error} onChange={setPw} />
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy || !pw}>Confirm</Button>
      </div>
      {error && <p className="k-error">{error}</p>}
    </form>
  );
}

/** Two password fields (new and again), checked. */
function NewPassword({ min, onSubmit, button }: { min: number; onSubmit: (pw: string) => Promise<void>; button: string }) {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const problem = a.length > 0 && [...a].length < min ? `Use at least ${min} characters.` : b.length > 0 && a !== b ? 'The passwords don’t match.' : '';
  const go = async () => {
    if (problem || !a || a !== b) return;
    setBusy(true);
    setError('');
    try {
      await onSubmit(a);
    } catch (e) {
      if (e instanceof PasswordError && e.unpaired) location.reload();
      setError(errorText(e));
    }
    setBusy(false);
  };
  return (
    <form className="new-password" onSubmit={(e) => { e.preventDefault(); go(); }}>
      <TextField type="password" placeholder="New password" aria-label="New password" autoFocus autoComplete="new-password" value={a} onChange={setA} />
      <TextField type="password" placeholder="Repeat the password" aria-label="Repeat the password" autoComplete="new-password" value={b} invalid={b.length > 0 && a !== b} onChange={setB} />
      {(problem || error) && <p className="k-error">{problem || error}</p>}
      <div className="password-submit"><Button type="submit" variant="primary" disabled={busy || !!problem || !a || a !== b}>{button}</Button></div>
    </form>
  );
}

/** Setting or changing the WebDE password. */
function PasswordSection({ source, onChange }: { source: PasswordSource; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  return (
    <>
      {source === 'config' ? (
        <p className="k-weak">The password is set in the configuration (<code>password_file</code>, <code>password_hash</code> or <code>WEBDE_PASSWORD</code>). Change it there.</p>
      ) : !open ? (
        <div className="set-actions"><Button onClick={() => setOpen(true)}>{source === 'none' ? 'Set password…' : 'Change password…'}</Button></div>
      ) : (
        <Panel className="password-card">
          {source === 'stored' && (
            <TextField type="password" placeholder="Current password" aria-label="Current password" autoComplete="current-password" value={current} onChange={setCurrent} />
          )}
          <NewPassword
            min={8}
            button={source === 'none' ? 'Set password' : 'Change password'}
            onSubmit={async (pw) => {
              await api.setPassword(pw, source === 'stored' ? current : undefined);
              setOpen(false);
              setCurrent('');
              toasts.show(source === 'none' ? 'Password set.' : 'Password changed. Other devices need the new password to unlock.', 5000);
              onChange();
            }}
          />
          <p className="k-weak">Changing the password locks all other devices, including the kiosk. They stay paired.</p>
          <div className="set-actions"><Button onClick={() => setOpen(false)}>Cancel</Button></div>
        </Panel>
      )}
    </>
  );
}

/** Instead of the desktop, before there's a password. */
export function SetupScreen({ me }: { me: Me }) {
  return (
    <MessageCard icon={KeyRound} tone="accent" title="Set a password for WebDE" className="login-card">
      <p>
        You use this password to unlock this {me.device.kind === 'kiosk' ? 'screen' : 'device'} and your other paired devices.
        Devices lock when they haven’t been used for a while. New devices still need a one-time link.
      </p>
      <NewPassword
        min={me.min_password}
        button="Set password"
        onSubmit={async (p) => {
          await api.setPassword(p);
          location.reload();
        }}
      />
    </MessageCard>
  );
}

/** Login services (WebDE-auth) this WebDE trusts: pair, unpair. */
function LoginServices({ services, onChange }: { services: LoginService[]; onChange: () => void }) {
  const [code, setCode] = useState<{ code: string; expires: number } | null>(null);
  const [now, setNow] = useState(Date.now() / 1000);
  useEffect(() => {
    if (!code) return;
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    const r = setInterval(onChange, 5000);
    return () => { clearInterval(t); clearInterval(r); };
  }, [code]);
  // Paired: the code did its job.
  const count = services.length;
  const [before, setBefore] = useState(count);
  useEffect(() => { if (count > before) setCode(null); setBefore(count); }, [count]);
  const pair = async () => {
    try {
      const r = await api.pairCode();
      setCode(r);
      setNow(Date.now() / 1000);
    } catch (e: any) {
      toasts.show(`Couldn’t create a code: ${e.message || e}`, 5000, 'critical');
    }
  };
  const unpair = async (s: LoginService) => {
    const ok = await confirmDialog(`Unpair “${s.name}”?`, 'People can no longer log in through this service, and browsers that logged in through it are logged out.', 'Unpair', true);
    if (!ok) return;
    try {
      await api.unpair(s.id);
    } catch (e: any) {
      toasts.show(`Couldn’t unpair the login service: ${e.message || e}`, 5000, 'critical');
      return;
    }
    // This browser may have been one of them.
    api.me().then(onChange, () => location.reload());
  };
  const left = code ? Math.max(0, Math.round(code.expires - now)) : 0;
  return (
    <>
      {services.map((s) => (
        <div key={s.id} className="set-device">
          <div className="set-device-main">
            <span>{s.name || 'Login service'}</span>
            <div className="k-weak">{s.url}, paired {ago(s.paired)}</div>
          </div>
          <div className="set-device-actions"><Button size="sm" variant="danger" onClick={() => unpair(s)}>Unpair</Button></div>
        </div>
      ))}
      <div className="set-actions">
        <Button icon={Plus} onClick={pair}>Pair a login service</Button>
      </div>
      {code && (
        <Panel className="device-link">
          {left > 0 ? (
            <div className="grow">
              <p>Enter this code in the login service:</p>
              <code className="pair-code">{code.code}</code>
              <p className="k-weak">This code works once and expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}. You can also run <code>webde --pair</code> on the server.</p>
            </div>
          ) : <p className="k-weak">The code has expired. Create a new one.</p>}
        </Panel>
      )}
    </>
  );
}

function AddDevice({ onAdded }: { onAdded: () => void }) {
  const [name, setName] = useState('');
  const [link, setLink] = useState<DeviceLink | null>(null);
  const [now, setNow] = useState(Date.now() / 1000);
  useEffect(() => {
    if (!link) return;
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    // Refresh the list now and then: the device shows up once it's used.
    const r = setInterval(onAdded, 5000);
    return () => { clearInterval(t); clearInterval(r); };
  }, [link]);
  const make = async () => {
    try {
      setLink(await api.addDevice(name.trim() || 'Device'));
      setNow(Date.now() / 1000);
    } catch (e: any) {
      toasts.show(`Couldn’t create a link: ${e.message || e}`, 5000, 'critical');
    }
  };
  const left = link ? Math.max(0, Math.round(link.expires - now)) : 0;
  return (
    <>
      <div className="set-add">
        <TextField className="set-grow" value={name} placeholder="Name, e.g. “Laptop”" aria-label="Device name" onChange={setName} onKeyDown={(e) => { if (e.key === 'Enter') make(); }} />
        <Button variant="primary" icon={Link} onClick={make}>Create link</Button>
      </div>
      {link && (
        <Panel className="device-link">
          {!link.reachable && (
            <p className="k-error">WebDE is only available on the server itself, so other devices can’t open this link. Choose a network under Remote access first.</p>
          )}
          {left > 0 ? (
            <>
              {link.qr && <img className="qr" alt="QR code of the link" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(link.qr)}`} />}
              <div className="grow">
                <p>Open this link on the other device, or scan the QR code.{link.urls.length > 1 ? ' If one address doesn’t load, try the next.' : ''}</p>
                {link.urls.map((u) => (
                  <div key={u} className="link-row">
                    <code className="grow link-url">{u}</code>
                    <Button size="sm" icon={Copy} onClick={() => navigator.clipboard?.writeText(u).then(() => toasts.show('Link copied.'), () => toasts.show('Couldn’t copy the link.', 5000, 'critical'))}>Copy</Button>
                  </div>
                ))}
                <p>Or enter this code on the other device’s login page:</p>
                <code className="pair-code">{link.code}</code>
                <p className="k-weak">The link and the code log in one device and expire in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}.</p>
              </div>
            </>
          ) : <p className="k-weak">The link has expired. Create a new one.</p>}
        </Panel>
      )}
    </>
  );
}

/** Logging in with a pairing code typed from another device's screen. */
function CodeLogin({ primary }: { primary: boolean }) {
  const [code, setCode] = useState('');
  // Dashes and spaces don't count; the server checks the rest.
  const typed = code.replace(/[\s-]/g, '').length;
  return (
    <form className="login-code" onSubmit={(e) => {
      e.preventDefault();
      if (typed === 12) location.href = `/login?t=${encodeURIComponent(code.trim())}`;
    }}>
      <label htmlFor="login-code">Have a pairing code?</label>
      <div className="login-code-row">
        <TextField id="login-code" className="set-grow" value={code} placeholder="XXXX-XXXX-XXXX" autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} onChange={setCode} />
        <Button type="submit" variant={primary ? 'primary' : 'secondary'} disabled={typed !== 12}>Log in</Button>
      </div>
    </form>
  );
}

/** Shown instead of the desktop until this browser logs in: it isn't
 * paired. Plain on purpose, and nothing of the settings is told to it. */
export function PairingScreen({ local, services = [], origins = [] }: { local: boolean; services?: LoginOption[]; origins?: string[] }) {
  // The login service sends the browser back here with a ticket.
  const href = (s: LoginOption) =>
    `${s.url}/login?webde=${encodeURIComponent(s.instance)}&return=${encodeURIComponent(location.origin)}`;
  return (
    <MessageCard icon={LogIn} tone="accent" title="Log in to WebDE" className="login-card"
      actions={<Button icon={RotateCw} onClick={() => location.reload()}>Try again</Button>}>
      {services.length > 0 && (
        <>
          <div className="login-services">
            {services.map((s) => (
              <a key={s.url} className="k-btn k-btn-primary" href={href(s)}><span className="k-btn-label">Log in with {s.name || 'the login service'}</span></a>
            ))}
          </div>
          <p className="login-or">or</p>
        </>
      )}
      {local ? (
        <>
          <p>This browser isn’t logged in. Run this command in a terminal on the server:</p>
          <pre className="login-command">webde --login-link</pre>
          <p>Then open the link it prints in this browser. The link works once.</p>
        </>
      ) : (
        <>
          <p>This device isn’t logged in. On a device that is, open <b>Devices &amp; login</b> in Settings and create a link. Then open the link here, scan its QR code, or enter its code below.</p>
          <p>You can also create a link in a terminal on the server: <code>webde --login-link --device "Name"</code></p>
        </>
      )}
      {/* The login services' buttons are the filled ones when there are any. */}
      <CodeLogin primary={services.length === 0} />
      {origins.length > 0 && (
        <>
          <p>If you’re already logged in at another address of this server, you can log in from there:</p>
          <div className="login-services">
            {origins.map((o) => (
              <a key={o} className="k-btn k-btn-secondary" href={`${o}/handoff?to=${encodeURIComponent(location.origin)}`}><span className="k-btn-label">Log in from {o.replace(/^https?:\/\//, '')}</span></a>
            ))}
          </div>
        </>
      )}
    </MessageCard>
  );
}
