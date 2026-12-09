// Logged-in browsers: Settings → Devices, and the screen a browser that
// isn't logged in sees instead of the desktop.

import { useEffect, useState } from 'react';
import { api, PasswordError, type DeviceInfo, type DeviceLink, type LoginOption, type LoginService, type Me, type PasswordSource } from '../api';
import { toasts } from '../store';
import { ask, confirmDialog } from './ui';

const KIND: Record<DeviceInfo['kind'], string> = {
  local: 'on this machine',
  kiosk: "this machine's screen",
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

export function DevicesPage() {
  const [list, setList] = useState<DeviceInfo[] | null>(null);
  const [services, setServices] = useState<LoginService[]>([]);
  const [links, setLinks] = useState(true);
  const [password, setPassword] = useState<PasswordSource>('stored');
  const [lockFor, setLockFor] = useState<{ id: string; secs: number } | null>(null);
  const [error, setError] = useState('');
  const load = () =>
    api.devices().then((r) => {
      setList(r.devices);
      setServices(r.services || []);
      setLinks(r.device_links !== false);
      setPassword(r.password);
    }, (e) => setError(String(e.message || e)));
  const serviceName = (id?: string) => services.find((s) => s.id === id)?.name || 'a login service';
  useEffect(() => { load(); }, []);

  const rename = async (d: DeviceInfo) => {
    const name = await ask('Rename device', d.name, 'Rename');
    if (!name?.trim()) return;
    await api.renameDevice(d.id, name).catch((e) => toasts.show(`rename failed: ${e.message || e}`));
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
      toasts.show(`couldn't log it out: ${e.message || e}`, 5000);
      return;
    }
    if (d.current) location.reload();
    else load();
  };

  return (
    <>
      <h2>Devices</h2>
      <p className="muted">
        Browsers logged in to WebDE, with a one-time link or through a login service. Logging one out also closes
        the sessions it has open (they keep running).
      </p>
      {error && <p className="error">{error}</p>}
      {list && (
        <div className="card">
          <ul className="plain-list device-list">
            {list.map((d) => (
              <li key={d.id} className="row">
                <div className="grow">
                  <b>{d.name}</b>{d.current && <span className="badge">this browser</span>}
                  <div className="muted">
                    {d.kind === 'ticket' ? `as ${d.user || '?'} through ${serviceName(d.service)}${d.method ? ` (${d.method})` : ''}` : KIND[d.kind]}
                    {d.browser && d.browser !== d.name ? ` · ${d.browser}` : ''} · last used {ago(d.last_seen)}
                    {d.expires > 0 && ` · logged out ${until(d.expires)}`}
                    {d.open > 0 && ` · ${d.open} session${d.open > 1 ? 's' : ''} open`}
                  </div>
                  {d.lock_after > 0 && (
                    <div className="muted row lock-row">
                      {d.state === 'locked' ? <span className="badge">locked</span> : null}
                      <label>
                        {d.kind === 'kiosk' ? 'Locks after idle for ' : 'Locks when unused for '}
                        <select
                          value={lockFor?.id === d.id ? lockFor.secs : d.lock_after}
                          onChange={(e) => setLockFor({ id: d.id, secs: Number(e.target.value) })}
                        >
                          {!LOCK_TIMES.some(([s]) => s === d.lock_after) && <option value={d.lock_after}>{duration(d.lock_after)}</option>}
                          {LOCK_TIMES.map(([s, label]) => <option key={s} value={s}>{label}</option>)}
                        </select>
                      </label>
                      {d.kind === 'kiosk' && <span>(and at each start)</span>}
                    </div>
                  )}
                  {lockFor?.id === d.id && lockFor.secs !== d.lock_after && (
                    <PasswordConfirm
                      label={`Lock “${d.name}” after ${duration(lockFor.secs)}: enter the WebDE password`}
                      onCancel={() => setLockFor(null)}
                      onConfirm={async (pw) => {
                        await api.setLockAfter(d.id, lockFor.secs, pw);
                        setLockFor(null);
                        load();
                      }}
                    />
                  )}
                </div>
                <button onClick={() => rename(d)}>Rename</button>
                <button className="danger" onClick={() => remove(d)}>Log out</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <PasswordSection source={password} onChange={load} />
      {links && password === 'none' ? (
        <>
          <h3>Add a device</h3>
          <p className="muted">Set a WebDE password first: other devices are only paired once there is one.</p>
        </>
      ) : links ? <AddDevice onAdded={load} /> : (
        <>
          <h3>Add a device</h3>
          <p className="muted">Login links for other devices are turned off (<code>device_links</code> in config.toml). Devices log in through a login service.</p>
        </>
      )}
      <LoginServices services={services} onChange={load} />
      <h3>On this machine</h3>
      <p className="muted">
        In a terminal, <code>webde --login-link</code> prints a link for a browser on this machine. These logins only
        work here, not from other devices or through a proxy.
      </p>
    </>
  );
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
    <div className="password-confirm">
      <div className="muted">{label}</div>
      <div className="row">
        <input type="password" className="grow" value={pw} autoFocus autoComplete="current-password" onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} />
        <button className="primary" disabled={busy || !pw} onClick={go}>OK</button>
        <button onClick={onCancel}>Cancel</button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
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
    <div className="new-password">
      <input type="password" placeholder="New password" autoFocus autoComplete="new-password" value={a} onChange={(e) => setA(e.target.value)} />
      <input type="password" placeholder="Again" autoComplete="new-password" value={b} onChange={(e) => setB(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} />
      {(problem || error) && <p className="error">{problem || error}</p>}
      <div className="row"><button className="primary" disabled={busy || !!problem || !a || a !== b} onClick={go}>{button}</button></div>
    </div>
  );
}

/** Settings → Devices → Password. */
function PasswordSection({ source, onChange }: { source: PasswordSource; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  return (
    <>
      <h3>Password</h3>
      <p className="muted">
        The WebDE password unlocks paired devices that locked: unused for too long, the kiosk at start or when left
        idle, or after the password changed. It never pairs a new device: that takes a link.
      </p>
      {source === 'config' ? (
        <p className="muted">It's set in the config (<code>password_file</code>, <code>password_hash</code> or <code>WEBDE_PASSWORD</code>): change it there.</p>
      ) : !open ? (
        <div className="row add-row"><button onClick={() => setOpen(true)}>{source === 'none' ? 'Set a password' : 'Change the password'}</button></div>
      ) : (
        <div className="card password-card">
          {source === 'stored' && (
            <input type="password" placeholder="Current password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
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
          <p className="muted">Changing it locks every other device, the kiosk included. They stay paired.</p>
          <div className="row"><button onClick={() => setOpen(false)}>Cancel</button></div>
        </div>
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
      <div className="session-notice blocking">
        <div className="panel notice-card login-card">
          <h2>Set a password for WebDE</h2>
          <p>
            It unlocks this {me.device.kind === 'kiosk' ? 'screen' : 'device'} and other paired devices when they lock
            (unused for a while, or the kiosk left idle). New devices still need a one-time link.
          </p>
          <NewPassword
            min={me.min_password}
            button="Set password"
            onSubmit={async (p) => {
              await api.setPassword(p);
              location.reload();
            }}
          />
        </div>
      </div>
    );
  }
  return (
    <div className="session-notice blocking">
      <div className="panel notice-card login-card">
        <h2>{me.device.kind === 'kiosk' ? 'WebDE is locked' : 'Unlock this device'}</h2>
        <p className="muted">{me.device.kind === 'kiosk' ? 'Enter the WebDE password.' : `${me.device.name}: paired, but locked. Enter the WebDE password.`}</p>
        <div className="row">
          <input type="password" className="grow" autoFocus autoComplete="current-password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && unlock()} />
          <button className="primary" disabled={busy || !pw || wait > 0} onClick={unlock}>Unlock</button>
        </div>
        {wait > 0 ? <p className="error">Too many wrong passwords. Try again in {wait} s.</p> : error && <p className="error">{error}</p>}
      </div>
    </div>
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
      toasts.show(`couldn't make a code: ${e.message || e}`, 5000);
    }
  };
  const unpair = async (s: LoginService) => {
    const ok = await confirmDialog(`Unpair “${s.name}”?`, 'It can no longer log anyone in here, and the browsers it logged in are logged out.', 'Unpair', true);
    if (!ok) return;
    try {
      await api.unpair(s.id);
    } catch (e: any) {
      toasts.show(`couldn't unpair it: ${e.message || e}`, 5000);
      return;
    }
    // This browser may have been one of them.
    api.me().then(onChange, () => location.reload());
  };
  const left = code ? Math.max(0, Math.round(code.expires - now)) : 0;
  return (
    <>
      <h3>Login services</h3>
      <p className="muted">
        A login service (WebDE-auth) logs people in with passkeys or passwords and sends them here, logged in.
      </p>
      {services.length > 0 && (
        <div className="card">
          <ul className="plain-list device-list">
            {services.map((s) => (
              <li key={s.id} className="row">
                <div className="grow">
                  <b>{s.name || 'Login service'}</b>
                  <div className="muted">{s.url} · paired {ago(s.paired)}</div>
                </div>
                <button className="danger" onClick={() => unpair(s)}>Unpair</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="row add-row">
        <button onClick={pair}>Pair a login service</button>
      </div>
      {code && (
        <div className="card device-link">
          {left > 0 ? (
            <div className="grow">
              <p>Enter this code in the login service:</p>
              <code className="pair-code">{code.code}</code>
              <p className="muted">Works once. Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}. Or, on this machine: <code>webde --pair</code>.</p>
            </div>
          ) : <p className="muted">The code expired. Make a new one.</p>}
        </div>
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
      toasts.show(`couldn't make a link: ${e.message || e}`, 5000);
    }
  };
  const left = link ? Math.max(0, Math.round(link.expires - now)) : 0;
  return (
    <>
      <h3>Add a device</h3>
      <p className="muted">Makes a link that logs one device in. It works once, for 10 minutes.</p>
      <div className="row add-row">
        <input className="grow" value={name} placeholder="Name, e.g. “Laptop”" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && make()} />
        <button className="primary" onClick={make}>Make a link</button>
      </div>
      {link && (
        <div className="card device-link">
          {!link.reachable && (
            <p className="error">WebDE only listens on this machine, so other devices can't reach it. Change the listen address in System (then restart WebDE).</p>
          )}
          {left > 0 ? (
            <>
              {link.qr && <img className="qr" alt="QR code of the link" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(link.qr)}`} />}
              <div className="grow">
                <p>Open this on the device, or scan the code{link.urls.length > 1 ? ' (if it doesn’t load, try the other addresses)' : ''}:</p>
                {link.urls.map((u) => (
                  <div key={u} className="row">
                    <code className="grow link-url">{u}</code>
                    <button onClick={() => navigator.clipboard?.writeText(u).then(() => toasts.show('copied'), () => toasts.show("couldn't copy"))}>Copy</button>
                  </div>
                ))}
                <p className="muted">Works once. Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}.</p>
              </div>
            </>
          ) : <p className="muted">The link expired. Make a new one.</p>}
        </div>
      )}
    </>
  );
}

/** Shown instead of the desktop until this browser logs in. */
export function LoginScreen({ local, services = [], origins = [] }: { local: boolean; services?: LoginOption[]; origins?: string[] }) {
  // The login service sends the browser back here with a ticket.
  const href = (s: LoginOption) =>
    `${s.url}/login?webde=${encodeURIComponent(s.instance)}&return=${encodeURIComponent(location.origin)}`;
  return (
    <div className="session-notice blocking">
      <div className="panel notice-card login-card">
        <h2>Log in to WebDE</h2>
        {services.length > 0 && (
          <>
            <div className="login-services">
              {services.map((s) => (
                <a key={s.url} className="button primary" href={href(s)}>Log in with {s.name || 'the login service'}</a>
              ))}
            </div>
            <p className="muted">Or:</p>
          </>
        )}
        {local ? (
          <>
            <p>This browser isn't logged in. In a terminal on this machine, run</p>
            <pre>webde --login-link</pre>
            <p>and open the link it prints here. It works once.</p>
          </>
        ) : (
          <>
            <p>This device isn't logged in. On a device that is, open <b>Settings → Devices → Add a device</b>, then open the link here or scan its code.</p>
            <p className="muted">Or, in a terminal on the machine WebDE runs on: <code>webde --login-link --device "Name"</code>.</p>
          </>
        )}
        {origins.length > 0 && (
          <>
            <p className="muted">Logged in at another address of this machine? Log in here from there:</p>
            <div className="login-services">
              {origins.map((o) => (
                <a key={o} className="button" href={`${o}/handoff?to=${encodeURIComponent(location.origin)}`}>From {o.replace(/^https?:\/\//, '')}</a>
              ))}
            </div>
          </>
        )}
        <div className="row"><button className="primary" onClick={() => location.reload()}>Try again</button></div>
      </div>
    </div>
  );
}
