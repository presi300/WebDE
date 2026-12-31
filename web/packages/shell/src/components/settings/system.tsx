// Settings → Sessions, Devices & login, System and About.

import { useEffect, useState } from 'react';
import { MonitorDown, RotateCcw } from 'lucide-react';
import { api, describeBuild, isMac, kiosk, manager, toasts, type Logs } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, Kbd, Panel, TextField } from '@webde/kit';
import { shell } from '../../shell/config';
import { installed } from '../../shell/installed';
import { auth } from '../dialogs/Auth';
import { SessionList } from '../bar';
import { tour } from '../tour/state';
import { AddDevicePanel, DeviceList, LoginServicesPanel, PasswordPanel } from '../login/Devices';
import { confirmDialog } from '../ui';
import { serverNumber, serverSelect, serverText, serverToggle, useLabel } from './controls';
import { useKept } from './kept';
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
      <b>{auth.registered ? 'Password prompts appear in WebDE' : 'Password prompts don’t appear in WebDE'}</b>
      <p className="k-weak">{auth.status || 'Checking…'}</p>
    </Panel>
  );
}

function Restart() {
  const [busy, setBusy] = useState(false);
  const restart = async () => {
    if (!(await confirmDialog('Restart WebDE?', 'The WebDE server restarts and this page reloads. If WebDE was updated, the new version starts. Sessions and their apps keep running.', 'Restart'))) return;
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
        if (Date.now() - t0 > 30000) { setBusy(false); toasts.show('WebDE didn’t restart in time. Check the server.', 8000, 'critical'); return; }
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
      Settings that come from the system configuration or a launch option are marked and can’t be changed here.
    </p>
  );
}

function LogLinks() {
  const [logs, setLogs] = useKept<Logs | null>('logs', null);
  useEffect(() => { api.logs().then(setLogs, () => {}); }, [setLogs]);
  const s = manager.active;
  const link = (path: string, label: string) => <a href={`/api/${path}`} target="_blank" rel="noreferrer">{label}</a>;
  const has = (name: string) => !!logs?.logs.some((l) => l.name === name);
  const when = (t: number) => new Date(t * 1000).toLocaleString();
  return (
    <div className="set-prose">
      <p className="k-weak">Logs open as text in a new tab. {logs && <>They’re stored in <code>{logs.dir}</code>.</>}</p>
      <ul>
        <li>{link('logs/server.log', 'WebDE log')}</li>
        {s && has(`session-${s.id}.log`) && <li>{link(`logs/session-${s.id}.log`, `Log of “${s.name}”`)}</li>}
        {s && has(`session-${s.id}.apps.log`) && <li>{link(`logs/session-${s.id}.apps.log`, `Output of apps in “${s.name}”`)}</li>}
        <li>{link('report', 'Bug report')}. Combines system details, settings, sessions, recent logs and crash reports so you can attach them to an issue. Check the contents before you share it.</li>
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
      <p>A Wayland desktop that runs in your browser.</p>
      <dl>
        {info?.build && <><dt>Build</dt><dd>{describeBuild(info.build)}</dd></>}
        <dt>Licence</dt><dd>GNU AGPL, version 3 or later</dd>
        <dt>Libraries</dt><dd><a href="/api/licences" target="_blank" rel="noreferrer">Included libraries and their licences</a></dd>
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
  if (installed.here) return <span className="k-weak">WebDE is running as an app</span>;
  if (installed.canInstall) return <Button icon={MonitorDown} onClick={() => void installed.install()}>Install…</Button>;
  return (
    <span className="k-weak set-hint">
      {isIos ? 'Tap Share, and then Add to Home Screen. You need to log in once more in the app.'
        : isSafari ? 'In Safari, choose File, and then Add to Dock.'
          : !window.isSecureContext ? 'This requires a page that’s opened over HTTPS.'
            : 'Choose Install in the browser’s menu. Chrome and Edge offer this if WebDE has a trusted certificate, which you can set up under Remote access. Firefox doesn’t support it.'}
    </span>
  );
}

function Tips() {
  return (
    <ul className="set-prose">
      <li>Hold <Kbd keys={['Alt']} /> and drag anywhere in a window to move it.</li>
      <li>Press <Kbd keys={['Ctrl', 'V']} /> to paste from this device’s clipboard into an app.</li>
      <li>Drop files from this device onto a window to upload them.</li>
      <li>Right-click bars, icons, title bars or the desktop for more options.</li>
      <li>Browsers reserve some shortcuts, such as Ctrl+W and Ctrl+T. In full screen (F11), Chromium-based browsers pass more of them to apps.</li>
    </ul>
  );
}

function ResetShell() {
  return <Button variant="danger" icon={RotateCcw} onClick={async () => {
    if (await confirmDialog('Reset the desktop?', 'Bars, widgets, desktop icons, pinned apps and appearance return to the defaults.', 'Reset', true)) shell.reset();
  }}>Reset</Button>;
}

export const system: SettingDef[] = [
  // ---------------------------------------------------------- sessions
  {
    id: 'sessions', section: 'sessions', group: 'Your sessions', scope: 'none', layout: 'stacked', label: 'Your sessions',
    description: 'If you open a session that’s shown in another tab, it moves to this one.',
    words: 'desktops workspaces switch new end close reconnect', Control: Sessions,
  },
  {
    id: 'session.restore', section: 'sessions', group: 'Recovery', label: 'Restore sessions',
    description: 'Whether to reopen the apps and windows of a session that crashed or was shut down.',
    words: 'crash recover recovery reopen resume reboot shutdown',
    ...serverSelect('session.restore', [['ask', 'Ask'], ['always', 'Always'], ['never', 'Never']], 'ask'),
  },
  // ---------------------------------------------------------- devices & sign-in
  {
    id: 'devices', section: 'devices', group: 'Logged-in devices', scope: 'account', layout: 'stacked', label: 'Logged-in devices',
    description: 'When you log out a device, its sessions close there but keep running on the server.',
    words: 'devices log out logout rename lock sign out phones laptops', Control: DeviceList,
  },
  {
    id: 'devices.add', section: 'devices', group: 'Add a device', scope: 'account', layout: 'stacked', label: 'Add a device',
    description: 'Creates a link, a QR code and a pairing code. Use one of them to log in one device within 10 minutes.',
    words: 'pair login link qr code pairing code type phone new', Control: AddDevicePanel,
  },
  {
    id: 'devices.local', section: 'devices', group: 'Add a device', scope: 'none', label: 'Log in on the server',
    description: 'To log in a browser on the server itself, run “webde --login-link” in a terminal and open the link it prints. The link doesn’t work on other devices or through a proxy.',
    words: 'terminal command login link', Control: () => null,
  },
  {
    id: 'password', section: 'devices', group: 'Password and services', scope: 'account', layout: 'stacked', label: 'WebDE password',
    description: 'Unlocks paired devices that are locked. Devices lock when they haven’t been used for a while and when the password changes. The kiosk also locks when it starts. New devices still need a link.',
    words: 'change set unlock lock screen', Control: PasswordPanel,
  },
  {
    id: 'login-services', section: 'devices', group: 'Password and services', scope: 'account', layout: 'stacked', label: 'Login services',
    description: 'Lets people log in with passkeys or passwords through a login service (WebDE-auth).',
    words: 'webde-auth passkeys pair unpair sso', Control: LoginServicesPanel,
  },
  {
    id: 'auth.prompts', section: 'devices', group: 'Password and services', scope: 'none', layout: 'stacked', label: 'Administrator password prompts',
    description: 'When an app needs an administrator’s password, WebDE can ask for it in this session.', words: 'polkit sudo admin authentication agent root',
    Control: AuthStatus,
  },
  {
    id: 'lock_after_days', section: 'devices', group: 'Add a device', advanced: true, label: 'Lock new devices after',
    description: 'How long a device can go unused before it asks for the WebDE password. Applies to devices that you add from now on. To change a device that’s already logged in, choose Edit next to it.', words: 'lock timeout',
    ...serverNumber('lock_after_days', 1, 3650, 14, 'days'),
  },
  {
    id: 'kiosk_lock_minutes', section: 'devices', group: 'Password and services', advanced: true, label: 'Lock the kiosk after',
    words: 'kiosk lock timeout idle', when: (e) => e.kiosk, ...serverNumber('kiosk_lock_minutes', 1, 1440, 10, 'minutes'),
  },
  {
    id: 'device_links', section: 'devices', group: 'Add a device', advanced: true, label: 'Login links for other devices',
    description: 'Lets you add devices with a link or a code. When this is off, other devices can only log in through a login service. Links created on the server still work.', words: 'pair qr',
    ...serverToggle('device_links'),
  },
  {
    id: 'ticket_hours', section: 'devices', group: 'Password and services', advanced: true, label: 'Login service session length',
    words: 'webde-auth session expiry', ...serverNumber('ticket_hours', 1, 24 * 365, 12, 'hours'),
  },
  // ---------------------------------------------------------- system
  {
    id: 'app.install', section: 'system', group: 'This device', scope: 'none', label: 'Install WebDE as an app',
    description: 'Opens WebDE in its own window, without the address bar and tabs, and adds an icon next to your other apps.',
    words: 'pwa standalone window home screen dock desktop shortcut', when: () => !kiosk, Control: InstallApp,
  },
  {
    id: 'restart', section: 'system', group: 'Server', scope: 'none', label: 'Restart WebDE',
    description: 'Also starts the new version if WebDE was updated. Sessions and their apps keep running.', words: 'reload update server', Control: Restart,
  },
  {
    id: 'listen', section: 'system', group: 'Server', label: 'Listen address', description: 'The address and port that WebDE uses. Takes effect after you restart WebDE.',
    words: 'port address network bind ip host lan', ...serverText('listen'),
  },
  {
    id: 'tls', section: 'system', group: 'Server', label: 'HTTPS',
    description: 'Encrypts connections. Other devices require HTTPS for video, sound, the microphone and the clipboard. Takes effect after you restart WebDE.',
    words: 'tls ssl secure encryption', ...serverToggle('tls'),
  },
  {
    id: 'tls_cert', section: 'system', group: 'Server', scope: 'server', keys: ['tls_cert', 'tls_key'], label: 'Certificate',
    description: 'The certificate and key as PEM files. If empty, WebDE uses a self-signed certificate and browsers show a warning the first time.', words: 'tls ssl https pem key', Control: Certificate,
  },
  {
    id: 'log_level', section: 'system', group: 'Troubleshooting', label: 'Log level',
    description: 'How much detail WebDE writes to its logs. Choose Debug to investigate a problem. Applies to new sessions immediately, and to the server after you restart WebDE.',
    words: 'logging debug verbose trace',
    ...serverSelect('log_level', [['error', 'Errors only'], ['warn', 'Warnings'], ['info', 'Normal'], ['debug', 'Debug'], ['trace', 'Everything (very large)']], 'info'),
  },
  {
    id: 'session.check_damage', section: 'system', group: 'Troubleshooting', advanced: true, label: 'Verify window updates',
    description: 'Compares each window update with a full copy and logs any differences. Helps to find drawing problems, but is slow.',
    words: 'damage debug drawing glitches', ...serverToggle('session.check_damage'),
  },
  {
    id: 'config.files', section: 'system', group: 'Saved settings', scope: 'none', layout: 'stacked', label: 'Settings files',
    words: 'config.toml file path', Control: ConfigFiles,
  },
  {
    id: 'config.reset', section: 'system', group: 'Saved settings', scope: 'none', label: 'Reset system settings',
    description: 'Resets every setting that’s saved on the server to its default. Choose Save afterwards to apply the change.', words: 'defaults factory', Control: ResetAll,
  },
  // ---------------------------------------------------------- about
  { id: 'about', section: 'about', scope: 'none', layout: 'bare', label: 'About WebDE', words: 'version info', Control: AboutWebDE },
  {
    id: 'logs', section: 'about', group: 'Troubleshooting', scope: 'none', layout: 'stacked', label: 'Logs and bug reports',
    words: 'bug report crash reports debug issue', Control: LogLinks,
  },
  { id: 'tips', section: 'about', group: 'Tips', scope: 'none', layout: 'bare', label: 'Tips', words: 'help shortcuts alt drag paste', Control: Tips },
  {
    id: 'tour', section: 'about', group: 'Tips', scope: 'none', label: 'Welcome tour',
    description: 'Shows where things are on the desktop.', words: 'help introduction guide first start onboarding', Control: () => <Button onClick={() => tour.start()}>Start the tour</Button>,
  },
  {
    id: 'shell.reset', section: 'about', group: 'Reset', scope: 'shell', label: 'Reset the desktop',
    description: 'Returns bars, widgets, desktop icons, pinned apps and appearance to the defaults.', words: 'factory defaults layout', Control: ResetShell,
  },
];
