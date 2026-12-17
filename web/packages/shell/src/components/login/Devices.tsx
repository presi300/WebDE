// Logged-in browsers: Settings → Devices & sign-in, and the screen a browser that
// isn't logged in sees instead of the desktop.

import { useEffect, useState } from 'react';
import { relayName } from '../Slowdown';
import { Copy, KeyRound, Link, LockKeyhole, LogIn, Plus, RotateCw } from 'lucide-react';
import { api, Emitter, PasswordError, type DeviceInfo, type DeviceLink, type LoginOption, type LoginService, type Me, type PasswordSource, toasts } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Badge, Button, MessageCard, Panel, Select, TextField } from '../../kit';
import { ask, confirmDialog } from '../ui';

const KIND: Record<DeviceInfo['kind'], string> = {
  local: 'on the server',
  kiosk: 'the kiosk',
  device: 'another device',
  ticket: 'through a login service',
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

function ago(t: number) {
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

/** Settings → Devices & sign-in: the logged-in browsers. */
export function DeviceList() {
  const { list, services, error, load } = store.use();
  const [lockFor, setLockFor] = useState<{ id: string; secs: number } | null>(null);
  const serviceName = (id?: string) => services.find((s) => s.id === id)?.name || 'a login service';

  const rename = async (d: DeviceInfo) => {
    const name = await ask('Rename device', d.name, 'Rename');
    if (!name?.trim()) return;
    await api.renameDevice(d.id, name).catch((e) => toasts.show(`Couldn't rename it: ${e.message || e}`, 5000, 'critical'));
    load();
  };
  const remove = async (d: DeviceInfo) => {
    const again = d.kind === 'ticket' ? 'It has to log in again to use WebDE.' : 'It needs a new login link to use WebDE again.';
    const ok = d.current
      ? await confirmDialog('Log out this browser?', again, 'Log out', true)
      : await confirmDialog(`Log out “${d.name}”?`, `${again}${d.open ? ' Its open sessions are closed there (they keep running).' : ''}`, 'Log out', true);
    if (!ok) return;
    try {
      await api.removeDevice(d.id);
    } catch (e: any) {
      toasts.show(`Couldn't log it out: ${e.message || e}`, 5000, 'critical');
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
        <Panel key={d.id} className="set-device">
          <div className="set-device-main">
            <div className="set-device-name"><b>{d.name}</b>{d.current && <Badge tone="accent">this browser</Badge>}{d.state === 'locked' && <Badge tone="warning">locked</Badge>}</div>
            <div className="k-weak">
              {d.kind === 'ticket' ? `as ${d.user || '?'} through ${serviceName(d.service)}${d.method ? ` (${d.method})` : ''}` : KIND[d.kind]}
              {d.browser && d.browser !== d.name ? ` · ${d.browser}` : ''} · last used {ago(d.last_seen)}
              {d.tailnet && ` · on Tailscale as ${d.tailnet.device} (${d.tailnet.user})${d.tailnet.relay ? `, relayed through ${relayName(d.tailnet.relay)}` : ''}`}
              {d.expires > 0 && ` · logged out ${until(d.expires)}`}
              {d.open > 0 && ` · ${d.open} session${d.open > 1 ? 's' : ''} open`}
            </div>
            {d.lock_after > 0 && (
              <div className="set-device-lock k-weak">
                <span>{d.kind === 'kiosk' ? 'Locks after idle for' : 'Locks when unused for'}</span>
                <Select size="sm" label="Lock after" value={String(lockFor?.id === d.id ? lockFor.secs : d.lock_after)}
                  options={[...(!LOCK_TIMES.some(([s]) => s === d.lock_after) ? [[String(d.lock_after), duration(d.lock_after)] as const] : []),
                    ...LOCK_TIMES.map(([s, label]) => [String(s), label] as const)]}
                  onChange={(v) => setLockFor({ id: d.id, secs: Number(v) })} />
                {d.kind === 'kiosk' && <span>(and at each start)</span>}
              </div>
            )}
            {lockFor?.id === d.id && lockFor.secs !== d.lock_after && (
              <PasswordConfirm
                label={`Enter the WebDE password to lock “${d.name}” after ${duration(lockFor.secs)}.`}
                onCancel={() => setLockFor(null)}
                onConfirm={async (pw) => {
                  await api.setLockAfter(d.id, lockFor.secs, pw);
                  setLockFor(null);
                  load();
                }}
              />
            )}
          </div>
          <div className="set-device-actions">
            <Button size="sm" onClick={() => rename(d)}>Rename</Button>
            <Button size="sm" variant="danger" onClick={() => remove(d)}>Log out</Button>
          </div>
        </Panel>
      ))}
    </div>
  );
}

/** Settings → Devices & sign-in: making a link for another device. */
export function AddDevicePanel() {
  const { links, password, load } = store.use();
  if (!links) return <p className="k-weak">Login links for other devices are off (<code>device_links</code> in config.toml). Devices log in through a login service.</p>;
  if (password === 'none') return <p className="k-weak">Set a WebDE password first. Other devices can only be paired once there is one.</p>;
  return <AddDevice onAdded={load} />;
}

/** Settings → Devices & sign-in: the password. */
export function PasswordPanel() {
  const { password, load } = store.use();
  return <PasswordSection source={password} onChange={load} />;
}

/** Settings → Devices & sign-in: login services. */
export function LoginServicesPanel() {
  const { services, load } = store.use();
  return <LoginServices services={services} onChange={load} />;
}

/** A password field with OK and Cancel, for changes that need it. */
function PasswordConfirm({ label, onConfirm, onCancel }: { label: string; onConfirm: (pw: string) => Promise<void>; onCancel: () => void }) {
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
        <Button type="submit" variant="primary" disabled={busy || !pw}>OK</Button>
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
  const problem = a.length > 0 && [...a].length < min ? `At least ${min} characters.` : b.length > 0 && a !== b ? "The passwords don't match." : '';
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
        <p className="k-weak">It's set in the config (<code>password_file</code>, <code>password_hash</code> or <code>WEBDE_PASSWORD</code>). Change it there.</p>
      ) : !open ? (
        <div className="set-actions"><Button onClick={() => setOpen(true)}>{source === 'none' ? 'Set a password' : 'Change the password'}</Button></div>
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
              toasts.show(source === 'none' ? 'Password set.' : 'Password changed. Every other device has to unlock with it.', 5000);
              onChange();
            }}
          />
          <p className="k-weak">Changing it locks every other device, the kiosk included. They stay paired.</p>
          <div className="set-actions"><Button onClick={() => setOpen(false)}>Cancel</Button></div>
        </Panel>
      )}
    </>
  );
}

/** Instead of the desktop on a paired device that locked, or before
 *  there's a password. */
export function LockScreen({ me }: { me: Me }) {
  const [pw, setPw] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retryAt, setRetryAt] = useState(me.retry_at);
  const [now, setNow] = useState(Date.now() / 1000);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, []);
  const wait = Math.max(0, Math.ceil(retryAt - now));
  const unlock = async () => {
    if (!pw || wait > 0) return;
    setBusy(true);
    setError('');
    try {
      await api.unlock(pw);
      location.reload();
      return;
    } catch (e) {
      if (e instanceof PasswordError) {
        if (e.unpaired) {
          location.reload();
          return;
        }
        if (e.retryAt) setRetryAt(e.retryAt);
        setError(e.message + (e.left !== undefined ? ` ${e.left} ${e.left === 1 ? 'try' : 'tries'} left before this device is logged out.` : ''));
      } else setError(errorText(e));
    }
    setPw('');
    setBusy(false);
  };
  if (me.state === 'setup') {
    return (
      <MessageCard icon={KeyRound} tone="accent" title="Set a password for WebDE" className="login-card">
        <p>
          It unlocks this {me.device.kind === 'kiosk' ? 'screen' : 'device'} and the other paired devices when they lock
          (after going unused, or the kiosk left idle). New devices still need a one-time link.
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
  const kiosk = me.device.kind === 'kiosk';
  return (
    <MessageCard icon={LockKeyhole} tone="accent" title={kiosk ? 'WebDE is locked' : 'Unlock this device'} className="login-card">
      <p>{kiosk ? 'Enter the WebDE password to unlock.' : `“${me.device.name}” is paired, but locked. Enter the WebDE password to unlock it.`}</p>
      <form className="password-row" onSubmit={(e) => { e.preventDefault(); unlock(); }}>
        <TextField type="password" className="set-grow" autoFocus autoComplete="current-password" placeholder="Password" aria-label="Password"
          value={pw} invalid={!!error} onChange={setPw} />
        <Button type="submit" variant="primary" disabled={busy || !pw || wait > 0}>Unlock</Button>
      </form>
      {wait > 0 ? <p className="k-error">Too many wrong passwords. Try again in {wait} s.</p> : error && <p className="k-error">{error}</p>}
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
      toasts.show(`Couldn't make a code: ${e.message || e}`, 5000, 'critical');
    }
  };
  const unpair = async (s: LoginService) => {
    const ok = await confirmDialog(`Unpair “${s.name}”?`, 'It can no longer log anyone in here, and the browsers it logged in are logged out.', 'Unpair', true);
    if (!ok) return;
    try {
      await api.unpair(s.id);
    } catch (e: any) {
      toasts.show(`Couldn't unpair it: ${e.message || e}`, 5000, 'critical');
      return;
    }
    // This browser may have been one of them.
    api.me().then(onChange, () => location.reload());
  };
  const left = code ? Math.max(0, Math.round(code.expires - now)) : 0;
  return (
    <>
      {services.map((s) => (
        <Panel key={s.id} className="set-device">
          <div className="set-device-main">
            <b>{s.name || 'Login service'}</b>
            <div className="k-weak">{s.url} · paired {ago(s.paired)}</div>
          </div>
          <div className="set-device-actions"><Button size="sm" variant="danger" onClick={() => unpair(s)}>Unpair</Button></div>
        </Panel>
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
              <p className="k-weak">Works once. Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}. Or, on the server: <code>webde --pair</code>.</p>
            </div>
          ) : <p className="k-weak">The code expired. Make a new one.</p>}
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
      toasts.show(`Couldn't make a link: ${e.message || e}`, 5000, 'critical');
    }
  };
  const left = link ? Math.max(0, Math.round(link.expires - now)) : 0;
  return (
    <>
      <div className="set-add">
        <TextField className="set-grow" value={name} placeholder="Name, e.g. “Laptop”" aria-label="Device name" onChange={setName} onKeyDown={(e) => { if (e.key === 'Enter') make(); }} />
        <Button variant="primary" icon={Link} onClick={make}>Make a link</Button>
      </div>
      {link && (
        <Panel className="device-link">
          {!link.reachable && (
            <p className="k-error">WebDE only listens on the server itself, so other devices can't reach it. Choose networks to serve it on in Remote access.</p>
          )}
          {left > 0 ? (
            <>
              {link.qr && <img className="qr" alt="QR code of the link" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(link.qr)}`} />}
              <div className="grow">
                <p>Open this on the device, or scan the QR code{link.urls.length > 1 ? ' (if it doesn’t load, try the other addresses)' : ''}:</p>
                {link.urls.map((u) => (
                  <div key={u} className="link-row">
                    <code className="grow link-url">{u}</code>
                    <Button size="sm" icon={Copy} onClick={() => navigator.clipboard?.writeText(u).then(() => toasts.show('Copied.'), () => toasts.show("Couldn't copy it.", 5000, 'critical'))}>Copy</Button>
                  </div>
                ))}
                <p>Or type this code on the device’s login page:</p>
                <code className="pair-code">{link.code}</code>
                <p className="k-weak">Works once, as a link or a code. Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}.</p>
              </div>
            </>
          ) : <p className="k-weak">The link expired. Make a new one.</p>}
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

/** Shown instead of the desktop until this browser logs in. */
export function LoginScreen({ local, services = [], origins = [] }: { local: boolean; services?: LoginOption[]; origins?: string[] }) {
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
          <p>This browser isn't logged in. In a terminal on the server, run</p>
          <pre className="login-command">webde --login-link</pre>
          <p>and open the link it prints here. The link works once.</p>
        </>
      ) : (
        <>
          <p>This device isn't logged in. On a device that is, open <b>Settings → Devices &amp; sign-in</b> and make a link, then open it here, scan its QR code or type its code below.</p>
          <p>Or, in a terminal on the machine WebDE runs on: <code>webde --login-link --device "Name"</code></p>
        </>
      )}
      {/* The login services' buttons are the filled ones when there are any. */}
      <CodeLogin primary={services.length === 0} />
      {origins.length > 0 && (
        <>
          <p>Logged in at another address of the server? Log in here from there:</p>
          <div className="login-services">
            {origins.map((o) => (
              <a key={o} className="k-btn k-btn-secondary" href={`${o}/handoff?to=${encodeURIComponent(location.origin)}`}><span className="k-btn-label">From {o.replace(/^https?:\/\//, '')}</span></a>
            ))}
          </div>
        </>
      )}
    </MessageCard>
  );
}
