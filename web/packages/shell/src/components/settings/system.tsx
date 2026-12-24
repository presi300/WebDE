// Settings → Sessions, Devices & sign-in, System and About.

import { useEffect, useState } from 'react';
import { MonitorDown, RotateCcw } from 'lucide-react';
import { api, describeBuild, isMac, kiosk, manager, toasts, type Logs } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, Kbd, Panel, TextField } from '../../kit';
import { shell } from '../../shell/config';
import { installed } from '../../shell/installed';
import { auth } from '../dialogs/Auth';
import { SessionList } from '../bar';
import { AddDevicePanel, DeviceList, LoginServicesPanel, PasswordPanel } from '../login/Devices';
import { confirmDialog } from '../ui';
import { serverNumber, serverSelect, serverText, serverToggle, useLabel } from './controls';
import type { SettingDef } from './model';
import { useLoaded, useServer } from './state';

function Sessions() {
  useEmitter(manager);
  useEffect(() => { manager.refresh(); }, []);
  return <Panel><SessionList big /></Panel>;
}

function AuthStatus() {
  useEmitter(auth);
  useEffect(() => auth.start(), []);
  return (
    <Panel className={`auth-status${auth.registered ? '' : ' warn'}`}>
      <b>{auth.registered ? 'Apps ask for passwords here' : 'Apps’ password prompts don’t come here'}</b>
      <p className="k-weak">{auth.status || 'checking…'}</p>
    </Panel>
  );
}

function Restart() {
  const [busy, setBusy] = useState(false);
  const restart = async () => {
    if (!(await confirmDialog('Restart WebDE?', 'The server restarts (with the build on disk, if WebDE was updated) and this page reloads. Sessions and their apps keep running.', 'Restart'))) return;
    setBusy(true);
    try { await fetch('/api/restart', { method: 'POST', headers: { 'X-WebDE': '1' } }); } catch { /* it's going down */ }
    // Back when it answers again.
    const t0 = Date.now();
    await new Promise((r) => setTimeout(r, 1200));
    for (;;) {
      try {
        await api.sessions();
        break;
      } catch {
        if (Date.now() - t0 > 30000) { setBusy(false); toasts.show('WebDE didn’t come back; check the server', 8000, 'critical'); return; }
        await new Promise((r) => setTimeout(r, 700));
      }
    }
    location.reload();
  };
  return <Button icon={RotateCcw} disabled={busy} onClick={restart}>{busy ? 'Restarting…' : 'Restart'}</Button>;
}

function Certificate() {
  const s = useServer();
  const label = useLabel();
  return (
    <span className="set-column">
      <TextField value={s.draft.tls_cert || ''} placeholder="/path/to/cert.pem" aria-label={`${label}: certificate file`} onCommit={(v) => s.set('tls_cert', v.trim() || null)} />
      <TextField value={s.draft.tls_key || ''} placeholder="/path/to/key.pem" aria-label={`${label}: key file`} onCommit={(v) => s.set('tls_key', v.trim() || null)} />
    </span>
  );
}

function ResetAll() {
  const s = useLoaded().server;
  return <Button disabled={!s} onClick={s?.resetAll}>Reset all</Button>;
}

function ConfigFiles() {
  const s = useLoaded().server;
  if (!s) return <span className="k-weak">Loading…</span>;
  return (
    <p className="k-weak">
      Your changes are saved to <code>{s.info.path}</code>
      {s.info.defaults_file && <>, on top of the system defaults in <code>{s.info.defaults_file}</code></>}.
      Settings the system or a launch option sets are marked, and can’t be changed here.
    </p>
  );
}

function LogLinks() {
  const [logs, setLogs] = useState<Logs | null>(null);
  useEffect(() => { api.logs().then(setLogs, () => {}); }, []);
  const s = manager.active;
  const link = (path: string, label: string) => <a href={`/api/${path}`} target="_blank" rel="noreferrer">{label}</a>;
  const has = (name: string) => !!logs?.logs.some((l) => l.name === name);
  const when = (t: number) => new Date(t * 1000).toLocaleString();
  return (
    <div className="set-prose">
      <p className="k-weak">Each opens as text in a new tab. {logs && <>They’re kept in <code>{logs.dir}</code>.</>}</p>
      <ul>
        <li>{link('logs/server.log', 'WebDE’s log')}</li>
        {s && has(`session-${s.id}.log`) && <li>{link(`logs/session-${s.id}.log`, `“${s.name}” session log`)}</li>}
        {s && has(`session-${s.id}.apps.log`) && <li>{link(`logs/session-${s.id}.apps.log`, `Output of apps in “${s.name}”`)}</li>}
        <li>{link('report', 'Bug report')}: system details, settings, sessions, recent logs and crash reports in one text, to attach to an issue (check it before sharing)</li>
      </ul>
      {!!logs?.crashes.length && (
        <>
          <p><b>Crash reports</b></p>
          <ul>
            {logs.crashes.slice(0, 8).map((c) => (
              <li key={c.name}>{link(`logs/crashes/${encodeURIComponent(c.name)}`, when(c.modified))}: {c.summary}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** Where this WebDE's source is. The licence has whoever changes WebDE and lets
 * others use it offer them theirs: then this is the address of that. */
const SOURCE = 'https://github.com/presi300/WebDE';

function AboutWebDE() {
  const info = useLoaded().server?.info;
  const s = manager.active;
  return (
    <div className="set-about">
      <h2>WebDE {info?.version}</h2>
      <p>A Wayland desktop whose window manager runs in the browser.</p>
      <dl>
        {info?.build && <><dt>Build</dt><dd>{describeBuild(info.build)}</dd></>}
        <dt>Licence</dt><dd>GNU AGPL, version 3 or later</dd>
        <dt>Libraries</dt><dd><a href="/api/licences" target="_blank" rel="noreferrer">Those built in, and their licences</a></dd>
        <dt>Source code</dt><dd><a href={SOURCE} target="_blank" rel="noreferrer">{SOURCE.replace('https://', '')}</a></dd>
        {s && <><dt>Session</dt><dd>{s.name}: <code>WAYLAND_DISPLAY={s.socketName}</code></dd></>}
        {info && <><dt>Config file</dt><dd><code>{info.path}</code></dd></>}
        {info && <><dt>Session files</dt><dd><code>{info.runtime_dir}</code></dd></>}
      </dl>
    </div>
  );
}

const isIos = /iP(hone|ad|od)/.test(navigator.userAgent) || (isMac && navigator.maxTouchPoints > 1);
const isSafari = /^((?!chrom|android|crios|fxios|edg).)*safari/i.test(navigator.userAgent);

/** Install WebDE as an app: the browser's own question where there is one,
 * else how it's done in this browser. */
function InstallApp() {
  useEmitter(installed);
  if (installed.here) return <span className="k-weak">Open as an app now</span>;
  if (installed.canInstall) return <Button icon={MonitorDown} onClick={() => void installed.install()}>Install…</Button>;
  return (
    <span className="k-weak set-hint">
      {isIos ? 'Tap Share, then Add to Home Screen. It asks you to log in once more.'
        : isSafari ? 'In Safari’s File menu, choose Add to Dock.'
          : !window.isSecureContext ? 'Browsers only install pages opened over HTTPS.'
            : 'Use Install in the browser’s menu. Chrome and Edge have it once the certificate is trusted (Remote access sets that up); Firefox doesn’t.'}
    </span>
  );
}

function Tips() {
  return (
    <ul className="set-prose">
      <li><Kbd keys={['Alt']} /> + drag moves any window.</li>
      <li>Paste with <Kbd keys={['Ctrl', 'V']} /> sends the browser clipboard to the app.</li>
      <li>Drop files from your computer onto an app window to upload them.</li>
      <li>Right-click bars, the desktop, icons and window title bars for more options.</li>
      <li>Browsers keep some shortcuts (Ctrl+W, Ctrl+T); in full screen (F11) Chromium hands more of them to apps.</li>
    </ul>
  );
}

function ResetShell() {
  return <Button variant="danger" icon={RotateCcw} onClick={async () => {
    if (await confirmDialog('Reset the shell?', 'Bars, widgets, desktop icons, pinned apps and appearance go back to the defaults.', 'Reset', true)) shell.reset();
  }}>Reset</Button>;
}

const ACCOUNT = 'Logging in';

export const system: SettingDef[] = [
  // ---------------------------------------------------------- sessions
  {
    id: 'sessions', section: 'sessions', group: 'Sessions', scope: 'none', layout: 'stacked', label: 'Your sessions',
    description: 'Each session is a desktop with its own apps, running on the server. A tab can show several. Opening one that another tab shows moves it here; closing a tab leaves its sessions running.',
    words: 'desktops workspaces switch new end close reconnect', Control: Sessions,
  },
  {
    id: 'session.restore', section: 'sessions', group: 'Sessions', label: 'Restore sessions',
    description: 'Start a session that crashed or was shut down again, with its apps and windows.',
    words: 'crash recover recovery reopen resume reboot shutdown',
    ...serverSelect('session.restore', [['ask', 'Ask'], ['always', 'Always'], ['never', 'Never']], 'ask'),
  },
  // ---------------------------------------------------------- devices & sign-in
  {
    id: 'devices', section: 'devices', group: 'Devices', scope: 'account', layout: 'stacked', label: 'Logged-in browsers',
    description: 'Logging one out closes its sessions there. They keep running.',
    words: 'devices log out logout rename lock sign out phones laptops', Control: DeviceList,
  },
  {
    id: 'devices.add', section: 'devices', group: 'Devices', scope: 'account', layout: 'stacked', label: 'Add a device',
    description: 'Makes a link, its QR code and a code to type, which log one device in. It works once, within 10 minutes.',
    words: 'pair login link qr code pairing code type phone new', Control: AddDevicePanel,
  },
  {
    id: 'devices.local', section: 'devices', group: 'Devices', scope: 'none', label: 'On the server',
    description: 'In a terminal, “webde --login-link” prints a link for a browser on the server. It doesn’t work from other devices or through a proxy.',
    words: 'terminal command login link', Control: () => null,
  },
  {
    id: 'password', section: 'devices', group: ACCOUNT, scope: 'account', layout: 'stacked', label: 'WebDE password',
    description: 'Unlocks paired devices that locked: after going unused, the kiosk at start or when idle, or after a password change. New devices still need a link.',
    words: 'change set unlock lock screen', Control: PasswordPanel,
  },
  {
    id: 'login-services', section: 'devices', group: ACCOUNT, scope: 'account', layout: 'stacked', label: 'Login services',
    description: 'A login service (WebDE-auth) signs people in with passkeys or passwords, then sends them here.',
    words: 'webde-auth passkeys pair unpair sso', Control: LoginServicesPanel,
  },
  {
    id: 'auth.prompts', section: 'devices', group: ACCOUNT, scope: 'none', layout: 'stacked', label: 'App password prompts',
    description: 'When an app needs an administrator’s password, WebDE asks for it here.', words: 'polkit sudo admin authentication agent root',
    Control: AuthStatus,
  },
  {
    id: 'lock_after_days', section: 'devices', group: ACCOUNT, advanced: true, label: 'Lock unused devices after (days)',
    description: 'For devices paired from now on. Each device can be changed above.', words: 'lock timeout',
    ...serverNumber('lock_after_days', 1, 3650, 14),
  },
  {
    id: 'kiosk_lock_minutes', section: 'devices', group: ACCOUNT, advanced: true, label: 'Lock the kiosk after (minutes idle)',
    words: 'kiosk lock timeout idle', when: (e) => e.kiosk, ...serverNumber('kiosk_lock_minutes', 1, 1440, 10),
  },
  {
    id: 'device_links', section: 'devices', group: ACCOUNT, advanced: true, label: 'Login links for other devices',
    description: 'When off, other devices log in only through a login service. Links made on the server still work.', words: 'pair qr',
    ...serverToggle('device_links'),
  },
  {
    id: 'ticket_hours', section: 'devices', group: ACCOUNT, advanced: true, label: 'Login service sign-ins last (hours)',
    words: 'webde-auth session expiry', ...serverNumber('ticket_hours', 1, 24 * 365, 12),
  },
  // ---------------------------------------------------------- system
  {
    id: 'app.install', section: 'system', group: 'This device', scope: 'none', label: 'Install WebDE as an app',
    description: 'Its own window, without the address bar and tabs, and an icon next to your other apps.',
    words: 'pwa standalone window home screen dock desktop shortcut', when: () => !kiosk, Control: InstallApp,
  },
  {
    id: 'restart', section: 'system', group: 'Server', scope: 'none', label: 'Restart WebDE',
    description: 'Runs the version on disk, if WebDE was updated. Sessions and their apps keep running.', words: 'reload update server', Control: Restart,
  },
  {
    id: 'listen', section: 'system', group: 'Server', label: 'Listen address', description: 'Takes effect after restarting WebDE.',
    words: 'port address network bind ip host lan', ...serverText('listen'),
  },
  {
    id: 'tls', section: 'system', group: 'Server', label: 'HTTPS',
    description: 'Other devices need it for video, sound, the microphone and the clipboard. Without your own certificate a self-signed one is used, and the browser warns once. Takes effect after restarting WebDE.',
    words: 'tls ssl secure encryption', ...serverToggle('tls'),
  },
  {
    id: 'tls_cert', section: 'system', group: 'Server', scope: 'server', keys: ['tls_cert', 'tls_key'], label: 'Certificate',
    description: 'PEM files. Leave empty for a self-signed one.', words: 'tls ssl https pem key', Control: Certificate,
  },
  {
    id: 'log_level', section: 'system', group: 'Problems', label: 'Log level',
    description: 'How much WebDE writes to its logs (About → Logs). Use Debug when tracking down a problem. New sessions use it at once, WebDE after a restart.',
    words: 'logging debug verbose trace',
    ...serverSelect('log_level', [['error', 'Errors only'], ['warn', 'Warnings'], ['info', 'Normal'], ['debug', 'Debug'], ['trace', 'Everything (very large)']], 'info'),
  },
  {
    id: 'session.check_damage', section: 'system', group: 'Problems', advanced: true, label: 'Verify window updates',
    description: 'Compares each partial update of a window with a full copy and logs differences. Slow; for finding drawing bugs.',
    words: 'damage debug drawing glitches', ...serverToggle('session.check_damage'),
  },
  {
    id: 'config.files', section: 'system', group: 'Saved settings', scope: 'none', layout: 'stacked', label: 'Where settings are saved',
    words: 'config.toml file path', Control: ConfigFiles,
  },
  {
    id: 'config.reset', section: 'system', group: 'Saved settings', scope: 'none', label: 'Reset system settings',
    description: 'Sets everything in config.toml back to the default. Save to keep it.', words: 'defaults factory', Control: ResetAll,
  },
  // ---------------------------------------------------------- about
  { id: 'about', section: 'about', scope: 'none', layout: 'bare', label: 'About WebDE', words: 'version info', Control: AboutWebDE },
  {
    id: 'logs', section: 'about', group: 'Problems', scope: 'none', layout: 'stacked', label: 'Logs and bug reports',
    words: 'bug report crash reports debug issue', Control: LogLinks,
  },
  { id: 'tips', section: 'about', group: 'Tips', scope: 'none', layout: 'bare', label: 'Tips', words: 'help shortcuts alt drag paste', Control: Tips },
  {
    id: 'shell.reset', section: 'about', group: 'Reset', scope: 'shell', label: 'Reset the shell',
    description: 'Bars, widgets, desktop icons, pinned apps and appearance go back to the defaults.', words: 'factory defaults layout', Control: ResetShell,
  },
];
