// Settings → Appearance: theme, colours, wallpaper, text, windows, cursor.

import { useEffect, useState } from 'react';
import { Select, TextField, cls } from '../../kit';
import { ACCENTS, WALLPAPERS, useShell } from '../../shell/config';
import { wallpaperCss } from '../Desktop';
import { setShell, shellSelect, shellSlider, shellToggle, useLabel, type Options } from './controls';
import type { SettingDef } from './model';

const FONTS: Options<string> = [
  ['', 'System'], ['Inter', 'Inter'], ['Cantarell', 'Cantarell'], ['Noto Sans', 'Noto Sans'], ['Roboto', 'Roboto'],
  ['Ubuntu', 'Ubuntu'], ['Fira Sans', 'Fira Sans'], ['IBM Plex Sans', 'IBM Plex Sans'], ['serif', 'Serif'], ['ui-monospace, monospace', 'Monospace'],
];

const CURSOR_SIZES: Options<string> = [['16', 'Small (16)'], ['24', 'Normal (24)'], ['32', 'Large (32)'], ['48', 'Larger (48)'], ['64', 'Huge (64)']];

function Accent() {
  const t = useShell().theme;
  return (
    <span className="set-swatches" role="radiogroup" aria-label={useLabel()}>
      {ACCENTS.map((a) => (
        <button key={a} type="button" role="radio" aria-checked={t.accent === a} aria-label={a} title={a}
          className={cls('set-swatch', t.accent === a && 'k-on')} style={{ background: a }} onClick={() => setShell((c) => { c.theme.accent = a; })} />
      ))}
      <label className={cls('set-swatch', 'set-swatch-custom', !ACCENTS.includes(t.accent) && 'k-on')} title="Another colour"
        style={{ background: ACCENTS.includes(t.accent) ? undefined : t.accent }}>
        <input type="color" value={t.accent} aria-label="Another colour" onChange={(e) => setShell((c) => { c.theme.accent = e.target.value; })} />
      </label>
    </span>
  );
}

function Wallpaper() {
  const t = useShell().theme;
  const custom = !WALLPAPERS[t.wallpaper];
  return (
    <div className="set-wallpapers">
      <div className="set-wallpaper-grid" role="radiogroup" aria-label={useLabel()}>
        {Object.keys(WALLPAPERS).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={t.wallpaper === k} className={cls('set-wallpaper', t.wallpaper === k && 'k-on')}
            style={{ background: WALLPAPERS[k] }} title={k} onClick={() => setShell((c) => { c.theme.wallpaper = k; })}><span>{k}</span></button>
        ))}
        {custom && <div className="set-wallpaper k-on" style={{ background: wallpaperCss(t.wallpaper) }}><span>yours</span></div>}
      </div>
      <TextField value={custom ? t.wallpaper : ''} placeholder="Your own: an image URL, a colour (#223344) or any CSS background" aria-label="Your own wallpaper"
        onCommit={(v) => setShell((c) => { c.theme.wallpaper = v.trim() || 'aurora'; })} />
    </div>
  );
}

function CursorTheme() {
  const t = useShell().theme;
  const [themes, setThemes] = useState<string[]>([]);
  useEffect(() => { fetch('/api/cursor-themes').then((r) => r.json()).then(setThemes, () => {}); }, []);
  return <Select value={t.cursorTheme || ''} label={useLabel()} options={[['', 'The browser’s'], ...themes.map((n) => [n, n] as const)]}
    onChange={(v) => setShell((c) => { c.theme.cursorTheme = v; })} />;
}

const clockSample = new Date(2000, 0, 1, 15, 5).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export const appearance: SettingDef[] = [
  {
    id: 'theme.mode', section: 'appearance', group: 'Style', scope: 'shell', label: 'Theme', words: 'dark mode light mode night colour scheme',
    ...shellSelect((c) => c.theme.mode, (c, v) => { c.theme.mode = v; }, [['dark', 'Dark'], ['light', 'Light']]),
  },
  {
    id: 'theme.accent', section: 'appearance', group: 'Style', scope: 'shell', label: 'Accent colour', description: 'Buttons, switches and what is chosen',
    words: 'color highlight tint', Control: Accent,
  },
  {
    id: 'theme.wallpaper', section: 'appearance', group: 'Style', scope: 'shell', label: 'Wallpaper', layout: 'stacked',
    words: 'background desktop picture image', choices: Object.keys(WALLPAPERS), Control: Wallpaper,
  },
  {
    id: 'theme.blur', section: 'appearance', group: 'Style', scope: 'shell', label: 'Translucent panels',
    description: 'Frosted glass bars and menus (costs some GPU)', words: 'blur glass transparency transparent',
    ...shellToggle((c) => c.theme.blur, (c, v) => { c.theme.blur = v; }),
  },
  {
    id: 'theme.animations', section: 'appearance', group: 'Style', scope: 'shell', label: 'Animations',
    description: 'Windows, menus and panels (off when the system asks for reduced motion)', words: 'motion effects transitions reduce',
    ...shellToggle((c) => c.theme.animations !== false, (c, v) => { c.theme.animations = v; }),
  },
  {
    id: 'theme.fontSize', section: 'appearance', group: 'Text', scope: 'shell', label: 'Text size', words: 'font size scale zoom bigger smaller',
    ...shellSlider((c) => c.theme.fontSize, (c, v) => { c.theme.fontSize = v; }, 11, 18, 1, (v) => `${v} px`),
  },
  {
    id: 'theme.fontFamily', section: 'appearance', group: 'Text', scope: 'shell', label: 'Font', description: 'For the shell; apps use their own',
    words: 'typeface',
    ...shellSelect((c) => c.theme.fontFamily || '', (c, v) => { c.theme.fontFamily = v; }, FONTS),
  },
  {
    id: 'theme.buttons', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Window buttons', description: 'Which side close, minimize and maximize are on',
    words: 'titlebar controls',
    ...shellSelect((c) => c.theme.buttons, (c, v) => { c.theme.buttons = v; }, [['right', 'Right'], ['left', 'Left']]),
  },
  {
    id: 'theme.titleAlign', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Window title', words: 'titlebar centre center align',
    ...shellSelect((c) => c.theme.titleAlign || 'left', (c, v) => { c.theme.titleAlign = v; }, [['left', 'On the left'], ['center', 'Centred']]),
  },
  {
    id: 'theme.titleDoubleClick', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Double-clicking a title bar', words: 'titlebar',
    ...shellSelect((c) => c.theme.titleDoubleClick || 'maximize', (c, v) => { c.theme.titleDoubleClick = v; },
      [['maximize', 'Maximizes'], ['minimize', 'Minimizes'], ['none', 'Does nothing']]),
  },
  {
    id: 'theme.radius', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Window corners', words: 'rounded radius round',
    ...shellSlider((c) => c.theme.radius, (c, v) => { c.theme.radius = v; }, 0, 16, 1, (v) => `${v} px`),
  },
  {
    id: 'theme.cursorTheme', section: 'appearance', group: 'Pointer', scope: 'shell', label: 'Cursor theme',
    description: 'For the shell and apps; apps that draw their own cursor pick it up when they start again', words: 'mouse pointer xcursor',
    Control: CursorTheme,
  },
  {
    id: 'theme.cursorSize', section: 'appearance', group: 'Pointer', scope: 'shell', label: 'Cursor size', words: 'mouse pointer big large',
    ...shellSelect((c) => String(c.theme.cursorSize || 24), (c, v) => { c.theme.cursorSize = Number(v); }, CURSOR_SIZES),
  },
  {
    id: 'theme.clock', section: 'appearance', group: 'Clock', scope: 'shell', label: 'Time format', words: '24 hour 12 hour am pm clock',
    ...shellSelect((c) => c.theme.clock || 'auto', (c, v) => { c.theme.clock = v; },
      [['auto', `As usual here (${clockSample})`], ['24', '24-hour (15:05)'], ['12', '12-hour (3:05 PM)']]),
  },
];
