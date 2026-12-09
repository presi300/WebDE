// Shell apps shown in windows: Settings.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type ConfigInfo, type LogLevel, type Logs, type Prefer, type Resize, type ServerConfig, type SettingSource, type StreamSettings, atPath, diff, equal, getPath, merge, manager, type Session, type Win, loadResolution, loadStreamPrefs, ownResolution, saveResolution, saveStreamPrefs, type Resolution, EVDEV, isMac, keyPrefs, type CmdKey, toasts } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import {
  ACCENTS, DESKTOP_WIDGET_INFO, WALLPAPERS, WIDGET_INFO, shell, uid, useShell,
  type BarWidgetType, type DesktopWidgetType, type Edge, type ShellConfig,
} from '../shell/config';
import { addBar, addToDesktop, loadApps, launcherOf, pin, SessionList } from './Bar';
import { addDesktopWidget, StreamMonitor, wallpaperCss } from './Desktop';
import { AppIcon, confirmDialog } from './ui';
import { auth } from './Auth';
import { Monitor } from './Monitor';
import { SoundSettings } from './Sound';
import { KioskSettingsPage } from './Kiosk';
import { DevicesPage } from './Devices';

type Section = 'appearance' | 'bars' | 'desktop' | 'apps' | 'sound' | 'keyboard' | 'kiosk' | 'streaming' | 'sessions' | 'devices' | 'system' | 'about';

const SECTIONS: [Section, string, string][] = [
  ['appearance', 'Appearance', '🎨'],
  ['bars', 'Bars & widgets', '▭'],
  ['desktop', 'Desktop', '🖥'],
  ['apps', 'Pinned apps', '📌'],
  ['sound', 'Sound', '🔊'],
  ['keyboard', 'Keyboard & mouse', '⌨'],
  ['kiosk', 'This screen', '🖵'],
  ['streaming', 'Streaming', '📶'],
  ['sessions', 'Sessions', '⧉'],
  ['devices', 'Devices', '🔑'],
  ['system', 'System', '🛠'],
  ['about', 'About', 'ℹ'],
];

/** Open Settings in the session in front (at a section). */
export function openSettings(section?: Section) {
  const s = manager.active;
  if (!s) {
    toasts.show('open a session first');
    return;
  }
  s.openWeb('settings', 'Settings', { w: 860, h: 600 }, section ? { section, at: Date.now() } : undefined);
}

/** Open the system monitor in the session in front. */
export function openMonitor() {
  const s = manager.active;
  if (!s) { toasts.show('open a session first'); return; }
  s.openWeb('monitor', 'System Monitor', { w: 900, h: 640 });
}

export function WebApp({ s, w }: { s: Session; w: Win }) {
  switch (w.web?.app) {
    case 'settings': return <Settings s={s} w={w} />;
    case 'monitor': return <Monitor />;
    default: return null;
  }
}

function Settings({ s, w }: { s: Session; w: Win }) {
  const want = (w.web?.props?.section as Section) || 'appearance';
  const [section, setSection] = useState<Section>(want);
  // Opened again at another section.
  useEffect(() => setSection(want), [want, w.web?.props?.at]);
  // "This screen" only where the machine shows WebDE itself (the kiosk).
  const [kiosk, setKiosk] = useState(false);
  useEffect(() => { api.config().then((c) => setKiosk(!!c.kiosk), () => {}); }, []);
  return (
    <div className="settings">
      <nav className="settings-nav">
        {SECTIONS.filter(([id]) => id !== 'kiosk' || kiosk || section === 'kiosk').map(([id, label, icon]) => (
          <button key={id} className={section === id ? 'active' : ''} onClick={() => setSection(id)}>
            <span className="nav-icon">{icon}</span>{label}
          </button>
        ))}
      </nav>
      <div className="settings-body">
        {section === 'appearance' && <Appearance />}
        {section === 'bars' && <Bars />}
        {section === 'desktop' && <DesktopSettings />}
        {section === 'apps' && <PinnedApps />}
        {section === 'sound' && <SoundSettings s={s} />}
        {section === 'keyboard' && <Keyboard />}
        {section === 'kiosk' && <KioskSettingsPage />}
        {section === 'streaming' && <Streaming s={s} />}
        {section === 'sessions' && <Sessions />}
        {section === 'devices' && <DevicesPage />}
        {section === 'system' && <System />}
        {section === 'about' && <About />}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ pieces

export function Row({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="set-row">
      <span className="set-label">{label}{hint && <small>{hint}</small>}</span>
      <span className="set-control">{children}</span>
    </label>
  );
}

export function Toggle({ value, onChange, disabled }: { value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={value} disabled={disabled} className={`toggle${value ? ' on' : ''}`}
      onClick={(e) => { e.preventDefault(); onChange(!value); }}><span /></button>
  );
}

export function Select<T extends string>({ value, options, onChange, disabled }: { value: T; options: [T, string][]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}

/** A text/number field that commits on blur or Enter. */
export function Field({ value, onCommit, type = 'text', placeholder, disabled, width }: { value: string | number; onCommit: (v: string) => void; type?: string; placeholder?: string; disabled?: boolean; width?: number }) {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  return (
    <input type={type} value={v} placeholder={placeholder} disabled={disabled} spellCheck={false} style={width ? { width } : undefined}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => { if (v !== String(value)) onCommit(v); }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
  );
}

const set = (fn: (c: ShellConfig) => void) => shell.update((c) => { fn(c); return c; });

// ------------------------------------------------------------ appearance

function Appearance() {
  const t = useShell().theme;
  return (
    <>
      <h2>Appearance</h2>
      <Row label="Theme">
        <Select value={t.mode} options={[['dark', 'Dark'], ['light', 'Light']]} onChange={(v) => set((c) => { c.theme.mode = v; })} />
      </Row>
      <Row label="Accent colour">
        <span className="swatches">
          {ACCENTS.map((a) => (
            <button key={a} type="button" className={`swatch${t.accent === a ? ' on' : ''}`} style={{ background: a }} onClick={() => set((c) => { c.theme.accent = a; })} />
          ))}
          <input type="color" value={t.accent} onChange={(e) => set((c) => { c.theme.accent = e.target.value; })} />
        </span>
      </Row>
      <div className="set-group">
        <div className="set-label">Wallpaper</div>
        <div className="wallpapers">
          {Object.keys(WALLPAPERS).map((k) => (
            <button key={k} type="button" className={`wallpaper${t.wallpaper === k ? ' on' : ''}`} style={{ background: WALLPAPERS[k] }}
              title={k} onClick={() => set((c) => { c.theme.wallpaper = k; })}><span>{k}</span></button>
          ))}
        </div>
        <Row label="Custom" hint="An image URL, a colour or any CSS background">
          <Field value={WALLPAPERS[t.wallpaper] ? '' : t.wallpaper} placeholder="https://… or #223344" width={260}
            onCommit={(v) => set((c) => { c.theme.wallpaper = v.trim() || 'aurora'; })} />
        </Row>
        <div className="wallpaper-preview" style={{ background: wallpaperCss(t.wallpaper) }} />
      </div>
      <Row label="Window corners" hint={`${t.radius} px`}>
        <input type="range" min={0} max={16} value={t.radius} onChange={(e) => set((c) => { c.theme.radius = Number(e.target.value); })} />
      </Row>
      <Row label="Window buttons">
        <Select value={t.buttons} options={[['right', 'Right'], ['left', 'Left']]} onChange={(v) => set((c) => { c.theme.buttons = v; })} />
      </Row>
      <Row label="Text size" hint={`${t.fontSize} px`}>
        <input type="range" min={11} max={18} value={t.fontSize} onChange={(e) => set((c) => { c.theme.fontSize = Number(e.target.value); })} />
      </Row>
      <Row label="Translucent panels" hint="Frosted glass bars and menus (costs some GPU)">
        <Toggle value={t.blur} onChange={(v) => set((c) => { c.theme.blur = v; })} />
      </Row>
      <Row label="Animations" hint="Windows, menus and panels (off when the system asks for reduced motion)">
        <Toggle value={t.animations !== false} onChange={(v) => set((c) => { c.theme.animations = v; })} />
      </Row>
      <Row label="Font" hint="For the shell">
        <Select value={t.fontFamily || ''} options={FONTS} onChange={(v) => set((c) => { c.theme.fontFamily = v; })} />
      </Row>
      <h3>Cursor</h3>
      <CursorRows />
      <h3>Windows</h3>
      <Row label="Title">
        <Select value={t.titleAlign || 'left'} options={[['left', 'On the left'], ['center', 'Centred']]} onChange={(v) => set((c) => { c.theme.titleAlign = v; })} />
      </Row>
      <Row label="Double-clicking a title bar">
        <Select value={t.titleDoubleClick || 'maximize'} options={[['maximize', 'Maximizes'], ['minimize', 'Minimizes'], ['none', 'Does nothing']]} onChange={(v) => set((c) => { c.theme.titleDoubleClick = v; })} />
      </Row>
      <h3>Clock</h3>
      <Row label="Time format">
        <Select value={t.clock || 'auto'} options={[['auto', `As usual here (${new Date(2000, 0, 1, 15, 5).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`], ['24', '24-hour (15:05)'], ['12', '12-hour (3:05 PM)']]} onChange={(v) => set((c) => { c.theme.clock = v; })} />
      </Row>
    </>
  );
}

// ------------------------------------------------------------ bars

const EDGE_NAMES: [Edge, string][] = [['bottom', 'Bottom'], ['top', 'Top'], ['left', 'Left'], ['right', 'Right']];

function Bars() {
  const bars = useShell().bars;
  const [adding, setAdding] = useState<Record<string, BarWidgetType>>({});
  const updateBar = (id: string, fn: (b: ShellConfig['bars'][0]) => void) => set((c) => { const b = c.bars.find((x) => x.id === id); if (b) fn(b); });
  return (
    <>
      <h2>Bars & widgets</h2>
      <p className="muted">Bars sit on the screen edges; windows are maximized into the space between them. Right-click a bar for quick edits.</p>
      {bars.map((bar, bi) => (
        <div key={bar.id} className="card">
          <div className="card-head">
            <b>Bar {bi + 1}</b>
            <Select value={bar.edge} options={EDGE_NAMES} onChange={(v) => updateBar(bar.id, (b) => { b.edge = v; })} />
            <span className="muted">size</span>
            <input type="range" min={28} max={72} value={bar.size} onChange={(e) => updateBar(bar.id, (b) => { b.size = Number(e.target.value); })} />
            <span className="muted">{bar.size}px</span>
            <span className="spacer" />
            <button className="danger" onClick={async () => {
              if (await confirmDialog('Remove this bar?', 'Its widgets are removed with it.', 'Remove', true)) set((c) => { c.bars = c.bars.filter((b) => b.id !== bar.id); });
            }}>Remove bar</button>
          </div>
          <ul className="widget-list">
            {bar.widgets.map((wd, i) => {
              const info = WIDGET_INFO[wd.type];
              return (
                <li key={wd.id}>
                  <span className="w-name" title={info?.description}>{info?.name || wd.type}</span>
                  <span className="w-opts">
                    {info?.options && Object.entries(info.options).map(([k, o]) => (
                      <label key={k} className="w-opt">
                        <input type="checkbox" checked={wd.props?.[k] !== undefined ? !!wd.props[k] : k === 'labels' || k === 'stats'}
                          onChange={(e) => updateBar(bar.id, (b) => { const x = b.widgets[i]; x.props = { ...(x.props || {}), [k]: e.target.checked }; })} />
                        {o.label}
                      </label>
                    ))}
                  </span>
                  <span className="w-actions">
                    <button disabled={i === 0} title="Move earlier" onClick={() => updateBar(bar.id, (b) => { [b.widgets[i - 1], b.widgets[i]] = [b.widgets[i], b.widgets[i - 1]]; })}>↑</button>
                    <button disabled={i === bar.widgets.length - 1} title="Move later" onClick={() => updateBar(bar.id, (b) => { [b.widgets[i + 1], b.widgets[i]] = [b.widgets[i], b.widgets[i + 1]]; })}>↓</button>
                    {bars.length > 1 && (
                      <select value="" title="Move to another bar" onChange={(e) => {
                        const to = e.target.value;
                        set((c) => {
                          const from = c.bars.find((b) => b.id === bar.id)!, dest = c.bars.find((b) => b.id === to)!;
                          const [moved] = from.widgets.splice(i, 1);
                          dest.widgets.push(moved);
                        });
                      }}>
                        <option value="">→</option>
                        {bars.filter((b) => b.id !== bar.id).map((b) => <option key={b.id} value={b.id}>Bar {bars.indexOf(b) + 1} ({b.edge})</option>)}
                      </select>
                    )}
                    <button className="danger" title="Remove" onClick={() => updateBar(bar.id, (b) => { b.widgets.splice(i, 1); })}>×</button>
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="add-row">
            <Select value={adding[bar.id] || 'clock'} options={(Object.keys(WIDGET_INFO) as BarWidgetType[]).map((k) => [k, WIDGET_INFO[k].name])}
              onChange={(v) => setAdding({ ...adding, [bar.id]: v })} />
            <button onClick={() => updateBar(bar.id, (b) => { b.widgets.push({ id: uid(), type: adding[bar.id] || 'clock' }); })}>Add widget</button>
            <small className="muted">{WIDGET_INFO[adding[bar.id] || 'clock'].description}</small>
          </div>
        </div>
      ))}
      <div className="row">
        <button className="primary" onClick={addBar}>+ Add bar</button>
        <button onClick={async () => {
          if (await confirmDialog('Reset bars?', 'Back to the default bar and widgets.', 'Reset')) set((c) => { c.bars = structuredClone(shell.defaults.bars); });
        }}>Reset to default</button>
      </div>
    </>
  );
}

// ------------------------------------------------------------ desktop

function DesktopSettings() {
  const d = useShell().desktop;
  const [type, setType] = useState<DesktopWidgetType>('clock');
  return (
    <>
      <h2>Desktop</h2>
      <Row label="Show icons"><Toggle value={d.showIcons} onChange={(v) => set((c) => { c.desktop.showIcons = v; })} /></Row>
      <Row label="Icon size" hint={`${d.iconSize} px`}>
        <input type="range" min={32} max={96} step={4} value={d.iconSize} onChange={(e) => set((c) => { c.desktop.iconSize = Number(e.target.value); })} />
      </Row>
      <h3>Icons</h3>
      <p className="muted">Add apps from the app menu (right-click → Add to desktop) or right-click the desktop. Drag icons to arrange them.</p>
      <ul className="plain-list">
        {d.icons.map((i) => (
          <li key={i.id}>
            <AppIcon name={i.icon} label={i.name} size={20} />
            <span className="grow">{i.name} <small className="muted">{i.cmd}</small></span>
            <button className="danger" onClick={() => set((c) => { c.desktop.icons = c.desktop.icons.filter((x) => x.id !== i.id); })}>Remove</button>
          </li>
        ))}
        {!d.icons.length && <li className="muted">No icons yet.</li>}
      </ul>
      <h3>Widgets</h3>
      <ul className="plain-list">
        {d.widgets.map((w) => (
          <li key={w.id}>
            <span className="grow">{DESKTOP_WIDGET_INFO[w.type]?.name || w.type}</span>
            <button className="danger" onClick={() => set((c) => { c.desktop.widgets = c.desktop.widgets.filter((x) => x.id !== w.id); })}>Remove</button>
          </li>
        ))}
      </ul>
      <div className="add-row">
        <Select value={type} options={(Object.keys(DESKTOP_WIDGET_INFO) as DesktopWidgetType[]).map((k) => [k, DESKTOP_WIDGET_INFO[k].name])} onChange={setType} />
        <button onClick={() => addDesktopWidget(type)}>Add widget</button>
        <small className="muted">{DESKTOP_WIDGET_INFO[type].description}</small>
      </div>
    </>
  );
}

// ------------------------------------------------------------ pinned apps

function PinnedApps() {
  const pinned = useShell().pinned;
  const [apps, setApps] = useState<Awaited<ReturnType<typeof loadApps>>>([]);
  const [q, setQ] = useState('');
  useEffect(() => { loadApps().then(setApps); }, []);
  const found = q.trim() ? apps.filter((a) => a.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 30) : [];
  return (
    <>
      <h2>Pinned apps</h2>
      <p className="muted">Shown by the “Pinned apps” widget.</p>
      <ul className="plain-list">
        {pinned.map((p, i) => (
          <li key={p.id}>
            <AppIcon name={p.icon} label={p.name} size={20} />
            <span className="grow">{p.name} <small className="muted">{p.cmd}</small></span>
            <button disabled={i === 0} onClick={() => set((c) => { [c.pinned[i - 1], c.pinned[i]] = [c.pinned[i], c.pinned[i - 1]]; })}>↑</button>
            <button disabled={i === pinned.length - 1} onClick={() => set((c) => { [c.pinned[i + 1], c.pinned[i]] = [c.pinned[i], c.pinned[i + 1]]; })}>↓</button>
            <button onClick={() => addToDesktop(p)} title="Add to desktop">🖥</button>
            <button className="danger" onClick={() => set((c) => { c.pinned = c.pinned.filter((x) => x.id !== p.id); })}>Unpin</button>
          </li>
        ))}
      </ul>
      <h3>Add an app</h3>
      <input className="wide" placeholder="Search installed apps…" value={q} onChange={(e) => setQ(e.target.value)} spellCheck={false} />
      <ul className="plain-list">
        {found.map((a) => (
          <li key={a.id}>
            <AppIcon name={a.icon || a.id} label={a.name} size={20} />
            <span className="grow">{a.name} <small className="muted">{a.exec}</small></span>
            <button onClick={() => pin(launcherOf(a))}>Pin</button>
          </li>
        ))}
      </ul>
    </>
  );
}

// ------------------------------------------------------------ streaming

const QUALITY: [StreamSettings['quality'], string][] = [
  ['auto', 'Automatic — lossless when the link allows'],
  ['lossless', 'Lossless — pixel-exact (games get far fewer frames)'],
  ['balanced', 'Balanced — lossy for big changes, then sharpened'],
  ['low', 'Low bandwidth — strong compression'],
];
const VIDEO: [StreamSettings['video'], string][] = [
  ['auto', 'Automatic (hardware if available)'],
  ['vaapi', 'Hardware (VAAPI)'],
  ['x264', 'Software (x264)'],
  ['off', 'Off — never use video'],
];

function Streaming({ s }: { s: Session }) {
  const [server, setServer] = useState<ServerConfig | null>(null);
  const [prefs, setPrefs] = useState(loadStreamPrefs());
  const [resolution, setResolution] = useState<Resolution>(loadResolution());
  useEffect(() => { api.config().then((c) => setServer(c.effective), () => {}); }, []);
  useEmitter(s);
  // What the session actually uses, when it has said so.
  const eff: StreamSettings = { ...(s.net?.prefs || server?.stream || DEFAULT_STREAM), ...(prefs || {}) };
  const update = (p: Partial<StreamSettings>) => {
    const next = { ...(prefs || {}), ...p };
    setPrefs(next);
    saveStreamPrefs(next);
    for (const x of manager.sessions.values()) x.sendStreamPrefs();
  };
  return (
    <>
      <h2>Streaming</h2>
      <p className="muted">How windows are sent to <b>this browser</b>. Applies at once to every session in this tab. Defaults for other browsers are under System.</p>
      <Row label="Quality"><Select value={eff.quality} options={QUALITY} onChange={(v) => update({ quality: v })} /></Row>
      <Row label="Video for busy windows" hint="Games and videos are sent as H.264"><Select value={eff.video} options={VIDEO} onChange={(v) => update({ video: v })} /></Row>
      <Row label="Resolution" hint={devicePixelRatio > 1 ? `This screen has ${devicePixelRatio}× pixels; 1× streams ${Math.round(devicePixelRatio * devicePixelRatio)}× less (a little softer)` : 'This screen is 1×'}>
        <Select value={resolution} options={[['device', 'Full (screen pixels)'], ['standard', 'Standard (1×, lighter)']]} disabled={devicePixelRatio <= 1}
          onChange={(v) => { saveResolution(v); setResolution(v); for (const x of manager.sessions.values()) x.sendOutput(); }} />
      </Row>
      <Row label="When windows move" hint={PREFER_HINT[eff.prefer || 'balanced']}>
        <Select value={eff.prefer || 'balanced'} options={[['smoothness', 'Prefer smoothness'], ['balanced', 'Balanced'], ['sharpness', 'Prefer sharpness']]}
          onChange={(v) => update({ prefer: v })} />
      </Row>
      <Row label="Resizing windows" hint={RESIZE_HINT[eff.resize || 'auto']}>
        <Select value={eff.resize || 'auto'} options={RESIZE} onChange={(v) => update({ resize: v })} />
      </Row>
      <Row label="Frame rate cap" hint="per window">
        <Select value={String(eff.max_fps)} options={[['15', '15 fps'], ['24', '24 fps'], ['30', '30 fps'], ['60', '60 fps'], ['90', '90 fps'], ['120', '120 fps'], ['144', '144 fps']]}
          onChange={(v) => update({ max_fps: Number(v) })} />
      </Row>
      <Row label="Bandwidth cap" hint="0 = adapt to the link">
        <span className="inline">
          <Field type="number" value={eff.max_kbps} width={100} onCommit={(v) => update({ max_kbps: Math.max(0, Number(v) || 0) })} />
          <span className="muted">kbit/s</span>
          {[['1 Mbit', 1000], ['5 Mbit', 5000], ['20 Mbit', 20000], ['none', 0]].map(([l, v]) => (
            <button key={l} type="button" onClick={() => update({ max_kbps: Number(v) })}>{l}</button>
          ))}
        </span>
      </Row>
      <div className="row">
        <button disabled={!prefs && !ownResolution()} onClick={() => {
          setPrefs(null);
          saveStreamPrefs(null);
          saveResolution(null);
          setResolution(loadResolution());
          // The host keeps a viewer's settings until told otherwise.
          for (const x of manager.sessions.values()) { x.sendStreamPrefs(); x.sendOutput(); }
        }}>Use the server defaults</button>
      </div>
      <h3>Live</h3>
      <div className="card"><StreamMonitor /></div>
      <p className="muted">Session “{s.name}”. Lossy updates are sharpened to lossless once a window settles.</p>
    </>
  );
}

const DEFAULT_STREAM: StreamSettings = { quality: 'auto', video: 'auto', max_fps: 60, max_kbps: 0, prefer: 'balanced', resize: 'auto' };

const PREFER_HINT: Record<Prefer, string> = {
  smoothness: 'Scrolling and animations go to video at once, big windows at half resolution; sharp again when they stop',
  balanced: 'Video for scrolling and animations; sharp again shortly after',
  sharpness: 'Video only for lasting motion, at a higher quality; sharp again quickly',
};

const RESIZE: [Resize, string][] = [
  ['auto', 'Automatic'],
  ['live', 'Live'],
  ['pause', 'When the pointer pauses'],
  ['release', 'On release'],
];

const RESIZE_HINT: Record<Resize, string> = {
  auto: 'Live on this machine and on a fast network, otherwise when the pointer pauses',
  live: 'The app redraws as you drag (smoothest on a fast network, laggy on a slow one)',
  pause: 'The app redraws when you stop moving, and when you let go',
  release: 'The app redraws when you let go',
};

function RestartRow() {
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
        if (Date.now() - t0 > 30000) { setBusy(false); toasts.show('WebDE didn’t come back; check the server', 8000); return; }
        await new Promise((r) => setTimeout(r, 700));
      }
    }
    location.reload();
  };
  return (
    <Row label="Restart WebDE" hint="Sessions keep running">
      <button type="button" disabled={busy} onClick={restart}>{busy ? 'Restarting…' : 'Restart'}</button>
    </Row>
  );
}

function AuthStatus() {
  useEmitter(auth);
  useEffect(() => auth.start(), []);
  return (
    <div className={`card auth-status${auth.registered ? '' : ' warn'}`}>
      <b>{auth.registered ? 'Apps ask for passwords here' : 'Apps’ password prompts don’t come here'}</b>
      <p className="muted">{auth.status || 'checking…'}</p>
    </div>
  );
}

const FONTS: [string, string][] = [
  ['', 'System'], ['Inter', 'Inter'], ['Cantarell', 'Cantarell'], ['Noto Sans', 'Noto Sans'], ['Roboto', 'Roboto'],
  ['Ubuntu', 'Ubuntu'], ['Fira Sans', 'Fira Sans'], ['IBM Plex Sans', 'IBM Plex Sans'], ['serif', 'Serif'], ['ui-monospace, monospace', 'Monospace'],
];

function CursorRows() {
  const t = useShell().theme;
  const [themes, setThemes] = useState<string[]>([]);
  useEffect(() => { fetch('/api/cursor-themes').then((r) => r.json()).then(setThemes, () => {}); }, []);
  return <>
    <Row label="Cursor theme" hint="Shell, apps' named cursors, and new apps (XCURSOR_THEME)">
      <Select value={t.cursorTheme || ''} options={[['', 'The browser’s'], ...themes.map((n) => [n, n] as [string, string])]} onChange={(v) => set((c) => { c.theme.cursorTheme = v; })} />
    </Row>
    <Row label="Cursor size" hint={`${t.cursorSize || 24} px`}>
      <Select value={String(t.cursorSize || 24)} options={[['16', 'Small (16)'], ['24', 'Normal (24)'], ['32', 'Large (32)'], ['48', 'Larger (48)'], ['64', 'Huge (64)']]}
        onChange={(v) => set((c) => { c.theme.cursorSize = Number(v); })} />
    </Row>
    {t.cursorTheme && <p className="muted small">Apps that draw their own cursor pick up a new theme when they start again.</p>}
  </>;
}

// ------------------------------------------------------------ keyboard

function Keyboard() {
  useEmitter(keyPrefs);
  const p = keyPrefs.value;
  return (
    <>
      <h2>Keyboard</h2>
      <p className="muted">Settings of <b>this browser</b>.</p>
      <Row label="Command (⌘) key" hint={isMac ? 'This is a Mac' : 'For Mac keyboards'}>
        <Select<CmdKey> value={p.cmd} options={[['ctrl', 'Ctrl, Mac-style'], ['super', 'Super']]} onChange={(v) => keyPrefs.set({ cmd: v })} />
      </Row>
      {isMac && p.cmd === 'ctrl' && <div className="card">
        <p>Apps get macOS shortcuts in Linux terms:</p>
        <ul className="keys-list">
          <li><kbd>⌘</kbd> + key → <kbd>Ctrl</kbd> + key (copy, paste, save…); in terminals <kbd>Ctrl</kbd>+<kbd>Shift</kbd> + key</li>
          <li><kbd>⌘</kbd><kbd>←</kbd> / <kbd>⌘</kbd><kbd>→</kbd> → <kbd>Home</kbd> / <kbd>End</kbd>; <kbd>⌘</kbd><kbd>↑</kbd> / <kbd>⌘</kbd><kbd>↓</kbd> → start / end of the document</li>
          <li><kbd>⌥</kbd><kbd>←</kbd> / <kbd>⌥</kbd><kbd>→</kbd> → by word; <kbd>⌥</kbd><kbd>⌫</kbd> deletes a word, <kbd>⌘</kbd><kbd>⌫</kbd> to the start of the line</li>
          <li><kbd>⌃</kbd> Control stays Ctrl (<kbd>⌃</kbd><kbd>C</kbd> interrupts in a terminal); <kbd>⌥</kbd> Option is Alt</li>
        </ul>
        <p className="muted">macOS keeps <kbd>⌘</kbd><kbd>Q</kbd>, <kbd>⌘</kbd><kbd>Tab</kbd>, <kbd>⌘</kbd><kbd>Space</kbd>, and the browser <kbd>⌘</kbd><kbd>W</kbd>/<kbd>T</kbd>/<kbd>N</kbd>; in full screen Chromium browsers hand over more of them.</p>
      </div>}
      <h3>Key test</h3>
      <p className="muted">Type here to see what the browser reports, if keys don't reach apps.</p>
      <KeyTest />
      <h3>Mouse capture test</h3>
      <p className="muted">Games capture the mouse (pointer lock). Click the box to see whether this browser allows it, and what movement it reports. Esc lets go.</p>
      <CaptureTest />
    </>
  );
}

function CaptureTest() {
  const [log, setLog] = useState<string[]>([]);
  const [moved, setMoved] = useState({ x: 0, y: 0, n: 0, max: 0 });
  const ref = useRef<HTMLDivElement>(null);
  const add = (l: string) => setLog((x) => [`${new Date().toLocaleTimeString()} ${l}`, ...x].slice(0, 10));
  useEffect(() => {
    const el = ref.current!;
    const change = () => add(document.pointerLockElement === el ? 'captured' : 'released');
    const error = () => add('pointerlockerror event');
    const move = (e: PointerEvent) => {
      if (document.pointerLockElement !== el) return;
      setMoved((m) => ({ x: m.x + e.movementX, y: m.y + e.movementY, n: m.n + 1, max: Math.max(m.max, Math.abs(e.movementX) + Math.abs(e.movementY)) }));
    };
    document.addEventListener('pointerlockchange', change);
    document.addEventListener('pointerlockerror', error);
    el.addEventListener('pointermove', move);
    return () => {
      document.removeEventListener('pointerlockchange', change);
      document.removeEventListener('pointerlockerror', error);
      el.removeEventListener('pointermove', move);
    };
  }, []);
  const capture = async () => {
    const el = ref.current as HTMLDivElement & { requestPointerLock(o?: { unadjustedMovement?: boolean }): Promise<void> | void };
    setMoved({ x: 0, y: 0, n: 0, max: 0 });
    try {
      await el.requestPointerLock({ unadjustedMovement: true });
      add('granted (raw movement)');
    } catch (e: any) {
      add(`raw movement refused: ${e?.name}: ${e?.message}`);
      try {
        await el.requestPointerLock();
        add('granted (accelerated movement)');
      } catch (e2: any) {
        add(`refused: ${e2?.name}: ${e2?.message}`);
      }
    }
  };
  const last = manager.active?.lockError;
  return (
    <div className="card key-test">
      <div ref={ref} className="capture-box" onClick={capture}>
        {moved.n ? `moved ${moved.x}, ${moved.y} in ${moved.n} events (largest step ${moved.max})` : 'Click to capture the mouse'}
      </div>
      <pre>{log.join('\n') || ' '}</pre>
      {last && <p className="muted">Last refusal for an app: {last}</p>}
    </div>
  );
}

function KeyTest() {
  const [log, setLog] = useState<string[]>([]);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const add = (line: string) => setLog((l) => [line, ...l].slice(0, 14));
    const mods = (e: KeyboardEvent) => ['ctrlKey', 'shiftKey', 'altKey', 'metaKey'].filter((m) => (e as any)[m]).map((m) => m.slice(0, -3)).join('+');
    const key = (e: KeyboardEvent) => add(`${e.type} key=${JSON.stringify(e.key)} code=${e.code || '""'} keyCode=${e.keyCode}${e.isComposing ? ' composing' : ''}${e.repeat ? ' repeat' : ''} ${mods(e)} → ${EVDEV[e.code] ?? 'no keycode'}`);
    const comp = (e: CompositionEvent) => add(`${e.type} ${JSON.stringify(e.data)}`);
    const input = (e: Event) => add(`input ${(e as InputEvent).inputType} ${JSON.stringify((e as InputEvent).data)}`);
    el.addEventListener('keydown', key);
    el.addEventListener('keyup', key);
    for (const t of ['compositionstart', 'compositionupdate', 'compositionend'] as const) el.addEventListener(t, comp);
    el.addEventListener('input', input);
    return () => {
      el.removeEventListener('keydown', key);
      el.removeEventListener('keyup', key);
      for (const t of ['compositionstart', 'compositionupdate', 'compositionend'] as const) el.removeEventListener(t, comp);
      el.removeEventListener('input', input);
    };
  }, []);
  return (
    <div className="card key-test">
      <textarea ref={ref} rows={2} placeholder="Click here and press keys" spellCheck={false} />
      <pre>{log.join('\n') || ' '}</pre>
      <p className="muted">{navigator.userAgent}</p>
    </div>
  );
}

// ------------------------------------------------------------ sessions

function Sessions() {
  useEmitter(manager);
  useEffect(() => { manager.refresh(); }, []);
  return (
    <>
      <h2>Sessions</h2>
      <p className="muted">
        Each session is a separate desktop with its own apps, running on the server independently of browser tabs.
        A tab can hold several sessions (switch between them here or with the Sessions widget). Opening a session that
        another tab shows moves it here; closing a tab leaves its sessions running.
      </p>
      <div className="card"><SessionList big /></div>
    </>
  );
}

// ------------------------------------------------------------ system

/** Where a server setting's value comes from, as a badge (nothing when it's
 * built in or your own choice). */
const SOURCE_BADGE: Partial<Record<SettingSource, [string, string]>> = {
  defaults: ['system default', 'Set in the system defaults file: Reset goes back to it'],
  env: ['system default', 'Set by an environment variable when WebDE was started: Reset goes back to it'],
  flag: ['set on the command line', 'A launch option sets this for as long as WebDE runs, whatever is saved here'],
};

interface SettingProps {
  keys: string[];
  label: ReactNode;
  hint?: ReactNode;
  info: ConfigInfo;
  draft: ServerConfig;
  setDraft: (fn: (d: ServerConfig | null) => ServerConfig) => void;
  children: ReactNode;
}

/** A server setting's row: its label with where the value comes from, its
 * control (disabled when the system or a launch option sets it) and Reset,
 * which goes back to the system's default. */
function Setting({ keys, label, hint, info, draft, setDraft, children }: SettingProps) {
  const locked = keys.some((k) => info.locked.includes(k));
  const fixed = locked || keys.some((k) => info.sources[k] === 'flag');
  const changed = keys.some((k) => !equal(getPath(draft, k), getPath(info.defaults, k)));
  // A system default is marked while the value still is one.
  const source = keys.map((k) => info.sources[k]).find((s) => s === 'flag' || ((s === 'defaults' || s === 'env') && !changed));
  const [text, title] = locked
    ? ['set by the system', 'The system sets this when WebDE is started: change it there']
    : (source && SOURCE_BADGE[source]) ?? [];
  const reset = !fixed && changed;
  return (
    <Row label={<span>{label}{text && <span className="badge" title={title}>{text}</span>}</span>} hint={hint}>
      {fixed ? <fieldset disabled className="set-fixed">{children}</fieldset> : children}
      {reset && <button className="set-reset" title="Go back to the system's default"
        onClick={(e) => { e.preventDefault(); setDraft((d) => keys.reduce((n, k) => merge(n, atPath(k, getPath(info.defaults, k))), d!)); }}>Reset</button>}
    </Row>
  );
}

function System() {
  const [info, setInfo] = useState<ConfigInfo | null>(null);
  const [draft, setDraft] = useState<ServerConfig | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const loaded = (i: ConfigInfo) => { setInfo(i); setDraft(structuredClone(i.effective)); };
  useEffect(() => {
    api.config().then(loaded, (e) => setError(String(e.message || e)));
  }, []);
  if (error) return <><h2>System</h2><p className="error">{error}</p></>;
  if (!info || !draft) return <><h2>System</h2><p className="muted">Loading…</p></>;
  const edit = (fn: (c: ServerConfig) => void) => setDraft((d) => { const n = structuredClone(d!); fn(n); return n; });
  const changes = diff(draft, info.effective) as Record<string, unknown> | undefined;
  const ctx = { info, draft, setDraft: (fn: (d: ServerConfig | null) => ServerConfig) => setDraft(fn) };
  const save = async () => {
    setSaving(true);
    try {
      loaded(await api.patchConfig(changes ?? {}));
      toasts.show('settings saved — new sessions use them');
      // Streaming defaults apply at once.
      manager.loadDefaults();
    } catch (e: any) {
      toasts.show(`saving failed: ${e.message || e}`, 5000);
    }
    setSaving(false);
  };
  /** Every setting back to the system's default, except those a launch
   * option sets. */
  const resetAll = () => setDraft(Object.entries(info.sources).filter(([, s]) => s === 'flag')
    .reduce((n, [k]) => merge(n, atPath(k, getPath(info.effective, k))), structuredClone(info.defaults)));
  return (
    <>
      <h2>System</h2>
      <p className="muted">
        Your changes are saved to <code>{info.path}</code>
        {info.defaults_file && <>, on top of the system defaults in <code>{info.defaults_file}</code></>}.
        They apply to <b>new sessions</b> (the listen address after restarting WebDE). Settings the system or a launch
        option sets are marked, and can't be changed here.
      </p>

      <h3>Sessions</h3>
      <Setting {...ctx} keys={['apps']} label="Apps to start" hint="One shell command per line, run in each new session">
        <textarea rows={3} value={draft.apps.join('\n')} spellCheck={false} onChange={(e) => edit((c) => { c.apps = e.target.value.split('\n').filter((l) => l.trim()); })} />
      </Setting>
      <Setting {...ctx} keys={['session.xwayland']} label="X11 apps (Xwayland)"><Toggle value={draft.session.xwayland} onChange={(v) => edit((c) => { c.session.xwayland = v; })} /></Setting>
      <Setting {...ctx} keys={['session.audio']} label="Sound" hint="Virtual speaker and microphone per session"><Toggle value={draft.session.audio} onChange={(v) => edit((c) => { c.session.audio = v; })} /></Setting>
      <Setting {...ctx} keys={['session.dbus']} label="Private D-Bus" hint="Apps started through D-Bus (file managers, links, notifications) open in the session, not on this computer's desktop"><Toggle value={draft.session.dbus} onChange={(v) => edit((c) => { c.session.dbus = v; })} /></Setting>
      <Setting {...ctx} keys={['session.gpu']} label="GPU apps" hint="Import GPU (dmabuf) buffers"><Toggle value={draft.session.gpu} onChange={(v) => edit((c) => { c.session.gpu = v; })} /></Setting>
      <Setting {...ctx} keys={['session.render_node']} label="Render node" hint="Empty: the first one found">
        <Field value={draft.session.render_node || ''} placeholder="/dev/dri/renderD128" onCommit={(v) => edit((c) => { c.session.render_node = v.trim() || null; })} />
      </Setting>
      <Setting {...ctx} keys={['session.restore']} label="Restore after a crash" hint="Start a session that crashed or was shut down again, with its apps and windows">
        <Select value={draft.session.restore || 'ask'} options={[['ask', 'Ask'], ['always', 'Always'], ['never', 'Never']]} onChange={(v) => edit((c) => { c.session.restore = v; })} />
      </Setting>
      <Setting {...ctx} keys={['session.drop_dir']} label="Dropped files folder" hint="Files dropped from your computer are saved here">
        <Field value={draft.session.drop_dir} onCommit={(v) => edit((c) => { c.session.drop_dir = v.trim(); })} />
      </Setting>

      <h3>Keyboard</h3>
      <Setting {...ctx} keys={['keyboard.layout']} label="Layout" hint="e.g. us, de, us,ru — match the browser's keyboard">
        <Field value={draft.keyboard.layout} placeholder="us" onCommit={(v) => edit((c) => { c.keyboard.layout = v.trim(); })} />
      </Setting>
      <Setting {...ctx} keys={['keyboard.variant']} label="Variant"><Field value={draft.keyboard.variant} placeholder="e.g. dvorak" onCommit={(v) => edit((c) => { c.keyboard.variant = v.trim(); })} /></Setting>
      <Setting {...ctx} keys={['keyboard.options']} label="Options"><Field value={draft.keyboard.options} placeholder="e.g. ctrl:nocaps" onCommit={(v) => edit((c) => { c.keyboard.options = v.trim(); })} /></Setting>

      <h3>Streaming defaults</h3>
      <p className="muted">What each browser starts with: Settings → Streaming changes them for one browser.</p>
      <Setting {...ctx} keys={['stream.quality']} label="Quality"><Select value={draft.stream.quality} options={QUALITY} onChange={(v) => edit((c) => { c.stream.quality = v; })} /></Setting>
      <Setting {...ctx} keys={['stream.video']} label="Video"><Select value={draft.stream.video} options={VIDEO} onChange={(v) => edit((c) => { c.stream.video = v; })} /></Setting>
      <Setting {...ctx} keys={['stream.prefer']} label="When windows move"><Select value={draft.stream.prefer || 'balanced'} options={[['smoothness', 'Prefer smoothness'], ['balanced', 'Balanced'], ['sharpness', 'Prefer sharpness']]} onChange={(v) => edit((c) => { c.stream.prefer = v as Prefer; })} /></Setting>
      <Setting {...ctx} keys={['stream.resize']} label="Resizing windows"><Select value={draft.stream.resize || 'auto'} options={RESIZE} onChange={(v) => edit((c) => { c.stream.resize = v; })} /></Setting>
      <Setting {...ctx} keys={['stream.resolution']} label="Resolution" hint="On high-DPI screens: full streams the screen's own pixels; standard streams 1×, a little softer but much less to send">
        <Select value={draft.stream.resolution || 'device'} options={[['device', 'Full (screen pixels)'], ['standard', 'Standard (1×, lighter)']]} onChange={(v) => edit((c) => { c.stream.resolution = v as Resolution; })} />
      </Setting>
      <Setting {...ctx} keys={['stream.max_fps']} label="Frame rate cap"><Field type="number" value={draft.stream.max_fps} width={80} onCommit={(v) => edit((c) => { c.stream.max_fps = Math.max(1, Math.min(240, Number(v) || 60)); })} /></Setting>
      <Setting {...ctx} keys={['stream.max_kbps']} label="Bandwidth cap (kbit/s)" hint="0 = none"><Field type="number" value={draft.stream.max_kbps} width={100} onCommit={(v) => edit((c) => { c.stream.max_kbps = Math.max(0, Number(v) || 0); })} /></Setting>

      <h3>Authentication prompts</h3>
      <AuthStatus />
      <h3>Server</h3>
      <RestartRow />
      <Setting {...ctx} keys={['log_level']} label="Log level" hint="How much WebDE writes to its logs (Settings → About → Logs). Use Debug while chasing a problem. Sessions started afterwards use it; WebDE itself after a restart">
        <Select value={draft.log_level || 'info'} options={[['error', 'Errors only'], ['warn', 'Warnings'], ['info', 'Normal'], ['debug', 'Debug'], ['trace', 'Everything (very large)']]} onChange={(v) => edit((c) => { c.log_level = v as LogLevel; })} />
      </Setting>
      <Setting {...ctx} keys={['listen']} label="Listen address" hint="Takes effect after restarting WebDE">
        <Field value={draft.listen} onCommit={(v) => edit((c) => { c.listen = v.trim(); })} />
      </Setting>
      <Setting {...ctx} keys={['tls']} label="HTTPS" hint="Needed on other devices for video, sound, microphone and clipboard (browsers only allow them on secure pages). Without a certificate of your own, a self-signed one is used: the browser warns once. Takes effect after restarting WebDE">
        <Toggle value={draft.tls} onChange={(v) => edit((c) => { c.tls = v; })} />
      </Setting>
      <Setting {...ctx} keys={['tls_cert', 'tls_key']} label="Certificate" hint="PEM files; empty: self-signed">
        <Field value={draft.tls_cert || ''} placeholder="/path/to/cert.pem" onCommit={(v) => edit((c) => { c.tls_cert = v.trim() || null; })} />
        <Field value={draft.tls_key || ''} placeholder="/path/to/key.pem" onCommit={(v) => edit((c) => { c.tls_key = v.trim() || null; })} />
      </Setting>

      <div className="save-bar">
        <button className="primary" disabled={!changes || saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button>
        <button disabled={!changes} onClick={() => setDraft(structuredClone(info.effective))}>Discard changes</button>
        <span className="spacer" />
        <button onClick={resetAll} title="Every setting back to the system's default (save to keep it)">Reset all</button>
      </div>
    </>
  );
}

// ------------------------------------------------------------ about

/** Links to the logs, crash reports and a bug report (each opens as plain
 * text in a new tab). */
function LogLinks() {
  const [logs, setLogs] = useState<Logs | null>(null);
  useEffect(() => { api.logs().then(setLogs, () => {}); }, []);
  const s = manager.active;
  const link = (path: string, label: string) => <a href={`/api/${path}`} target="_blank" rel="noreferrer">{label}</a>;
  const has = (name: string) => !!logs?.logs.some((l) => l.name === name);
  const when = (t: number) => new Date(t * 1000).toLocaleString();
  return (
    <>
      <h3>Logs</h3>
      <p className="muted">Each opens as text in a new tab. {logs && <>They're kept in <code>{logs.dir}</code>.</>}</p>
      <ul>
        <li>{link('logs/server.log', "WebDE's log")}</li>
        {s && has(`session-${s.id}.log`) && <li>{link(`logs/session-${s.id}.log`, `“${s.name}” session log`)}</li>}
        {s && has(`session-${s.id}.apps.log`) && <li>{link(`logs/session-${s.id}.apps.log`, `Output of apps in “${s.name}”`)}</li>}
        <li>{link('report', 'Bug report')}: system details, settings, sessions, recent logs and crash reports in one text, to attach to an issue (check it before sharing)</li>
      </ul>
      {!!logs?.crashes.length && (
        <>
          <h3>Crash reports</h3>
          <ul>
            {logs.crashes.slice(0, 8).map((c) => (
              <li key={c.name}>{link(`logs/crashes/${encodeURIComponent(c.name)}`, when(c.modified))}: {c.summary}</li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function About() {
  const [info, setInfo] = useState<ConfigInfo | null>(null);
  useEffect(() => { api.config().then(setInfo, () => {}); }, []);
  const s = manager.active;
  return (
    <>
      <h2>WebDE {info?.version}</h2>
      <p>A Wayland desktop whose window manager runs in the browser.</p>
      <dl className="about">
        {s && <><dt>Session</dt><dd>{s.name} — <code>WAYLAND_DISPLAY={s.socketName}</code></dd></>}
        {info && <><dt>Config file</dt><dd><code>{info.path}</code></dd></>}
        {info && <><dt>Session files</dt><dd><code>{info.runtime_dir}</code></dd></>}
      </dl>
      <LogLinks />
      <h3>Tips</h3>
      <ul>
        <li><kbd>Alt</kbd> + drag moves any window.</li>
        <li>Paste with <kbd>Ctrl</kbd>+<kbd>V</kbd> sends the browser clipboard to the app.</li>
        <li>Drop files from your computer onto an app window to upload them.</li>
        <li>Right-click bars, the desktop, icons and window title bars for more options.</li>
        <li>Browsers keep some shortcuts (Ctrl+W, Ctrl+T); in fullscreen (F11) Chromium hands more of them to apps.</li>
      </ul>
      <div className="row">
        <button onClick={async () => {
          if (await confirmDialog('Reset the shell?', 'Bars, widgets, desktop icons, pinned apps and appearance go back to the defaults.', 'Reset', true)) shell.reset();
        }}>Reset shell layout</button>
      </div>
    </>
  );
}
