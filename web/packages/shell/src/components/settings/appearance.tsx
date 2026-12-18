// Settings → Appearance: theme, colours, wallpaper, text, windows, cursor.

import { useEffect, useState } from 'react';
import { OptionCards, Select, Swatches, TextField, type CardOption } from '../../kit';
import { ACCENTS, WALLPAPERS, useShell } from '../../shell/config';
import { wallpaperCss } from '../Desktop';
import { setShell, shellCards, shellSelect, shellSlider, shellToggle, useLabel, type Options } from './controls';
import { buttonsOf, ButtonsPreview, ThemePreview } from './previews';
import type { SettingDef } from './model';

const FONTS: Options<string> = [
  ['', 'System'], ['Inter', 'Inter'], ['Cantarell', 'Cantarell'], ['Noto Sans', 'Noto Sans'], ['Roboto', 'Roboto'],
  ['Ubuntu', 'Ubuntu'], ['Fira Sans', 'Fira Sans'], ['IBM Plex Sans', 'IBM Plex Sans'], ['serif', 'Serif'], ['ui-monospace, monospace', 'Monospace'],
];

const CURSOR_SIZES: Options<string> = [['16', 'Small (16)'], ['24', 'Normal (24)'], ['32', 'Large (32)'], ['48', 'Larger (48)'], ['64', 'Huge (64)']];

function Accent() {
  const t = useShell().theme;
  return <Swatches value={t.accent} colors={ACCENTS} label={useLabel()} custom onChange={(a) => setShell((c) => { c.theme.accent = a; })} />;
}

const WALLPAPER_NAMES = Object.keys(WALLPAPERS);
const wallpaperName = (k: string) => k[0].toUpperCase() + k.slice(1);

/** The wallpapers as pictures (and yours, when it's your own), and a field
 * for your own. */
function Wallpaper() {
  const t = useShell().theme;
  const custom = !WALLPAPERS[t.wallpaper];
  const options: CardOption<string>[] = WALLPAPER_NAMES.map((k) => ({ value: k, label: wallpaperName(k), preview: <span className="set-wallpaper" style={{ background: WALLPAPERS[k] }} /> }));
  if (custom) options.push({ value: t.wallpaper, label: 'Yours', preview: <span className="set-wallpaper" style={{ background: wallpaperCss(t.wallpaper) }} /> });
  return (
    <div className="set-wallpapers">
      <OptionCards value={t.wallpaper} options={options} minWidth={112} label={useLabel()} onChange={(v) => setShell((c) => { c.theme.wallpaper = v; })} />
      <TextField value={custom ? t.wallpaper : ''} placeholder="Your own: an image URL, a colour (#223344) or any CSS background" aria-label="Your own wallpaper"
        onCommit={(v) => setShell((c) => { c.theme.wallpaper = v.trim() || 'aurora'; })} />
    </div>
  );
}

function CursorTheme() {
  const t = useShell().theme;
  const [themes, setThemes] = useState<string[]>([]);
  useEffect(() => { fetch('/api/cursor-themes').then((r) => r.json()).then(setThemes, () => {}); }, []);
  return <Select value={t.cursorTheme || ''} label={useLabel()} options={[['', 'Browser default'], ...themes.map((n) => [n, n] as const)]}
    onChange={(v) => setShell((c) => { c.theme.cursorTheme = v; })} />;
}

const clockSample = new Date(2000, 0, 1, 15, 5).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export const appearance: SettingDef[] = [
  {
    id: 'theme.mode', section: 'appearance', group: 'Style', scope: 'shell', label: 'Theme', layout: 'stacked', words: 'dark mode light mode night colour scheme',
    ...shellCards((c) => c.theme.mode, (c, v) => { c.theme.mode = v; }, [{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }],
      { columns: 2, preview: (mode, c) => <ThemePreview mode={mode} theme={c.theme} /> }),
  },
  {
    id: 'theme.accent', section: 'appearance', group: 'Style', scope: 'shell', label: 'Accent colour', description: 'Buttons, switches and selections',
    words: 'color highlight tint', Control: Accent,
  },
  {
    id: 'theme.wallpaper', section: 'appearance', group: 'Style', scope: 'shell', label: 'Wallpaper', layout: 'stacked',
    words: 'background desktop picture image', choices: WALLPAPER_NAMES.map(wallpaperName), Control: Wallpaper,
  },
  {
    id: 'theme.blur', section: 'appearance', group: 'Style', scope: 'shell', label: 'Translucent panels',
    description: 'Frosted-glass bars, menus and All windows. Turn it off if the desktop feels slow.', words: 'blur glass transparency transparent effects performance slow gpu',
    ...shellToggle((c) => c.theme.blur, (c, v) => { c.theme.blur = v; }),
  },
  {
    id: 'theme.animations', section: 'appearance', group: 'Style', scope: 'shell', label: 'Animations',
    description: 'For windows, menus and panels. Off when the system asks for reduced motion.', words: 'motion effects transitions reduce',
    ...shellToggle((c) => c.theme.animations !== false, (c, v) => { c.theme.animations = v; }),
  },
  {
    id: 'theme.fontSize', section: 'appearance', group: 'Text', scope: 'shell', label: 'Text size', words: 'font size scale zoom bigger smaller',
    ...shellSlider((c) => c.theme.fontSize, (c, v) => { c.theme.fontSize = v; }, 11, 18, 1, (v) => `${v} px`),
  },
  {
    id: 'theme.fontFamily', section: 'appearance', group: 'Text', scope: 'shell', label: 'Font', description: 'For the shell. Apps use their own.',
    words: 'typeface',
    ...shellSelect((c) => c.theme.fontFamily || '', (c, v) => { c.theme.fontFamily = v; }, FONTS),
  },
  {
    id: 'theme.buttonStyle', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Window button style', layout: 'stacked',
    description: 'How minimize, maximize and close look', words: 'titlebar controls circles traffic lights icons',
    ...shellCards((c) => c.theme.buttonStyle, (c, v) => { c.theme.buttonStyle = v; }, [{ value: 'icons', label: 'Icons' }, { value: 'circles', label: 'Coloured circles' }],
      { columns: 2, preview: (style, c) => <ButtonsPreview buttons={{ ...buttonsOf(c.theme), style }} label={style === 'icons' ? 'Window buttons as icons' : 'Window buttons as coloured circles'} /> }),
  },
  {
    id: 'theme.buttons', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Window button placement', layout: 'stacked',
    description: 'Which end of the title bar they’re at. The app’s icon takes the other end.', words: 'titlebar controls side left right',
    ...shellCards((c) => c.theme.buttons, (c, v) => { c.theme.buttons = v; }, [{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }],
      { columns: 2, preview: (placement, c) => <ButtonsPreview buttons={{ ...buttonsOf(c.theme), placement }} label={`Window buttons on the ${placement}`} /> }),
  },
  {
    id: 'theme.titleAlign', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Window title', description: 'With the buttons on the left, it’s always centred.', words: 'titlebar centre center align',
    ...shellSelect((c) => c.theme.titleAlign || 'left', (c, v) => { c.theme.titleAlign = v; }, [['left', 'On the left'], ['center', 'Centred']]),
  },
  {
    id: 'theme.titleDoubleClick', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Double-clicking a title bar', words: 'titlebar',
    ...shellSelect((c) => c.theme.titleDoubleClick || 'maximize', (c, v) => { c.theme.titleDoubleClick = v; },
      [['maximize', 'Maximizes'], ['minimize', 'Minimizes'], ['none', 'Does nothing']]),
  },
  {
    id: 'theme.snap', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Snap windows to the screen’s edges',
    description: 'Drag a window to a side for half the screen, a corner for a quarter, the top to maximize it.', words: 'tile tiling half quarter aero snapping',
    ...shellToggle((c) => c.theme.snap !== false, (c, v) => { c.theme.snap = v; }),
  },
  {
    id: 'theme.offerTab', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Offer full-screen apps their own tab',
    description: 'A short prompt when an app goes full screen. Any window’s menu can open it in its own tab, too.', words: 'browser tab game fullscreen window prompt popup',
    ...shellToggle((c) => c.theme.offerTab !== false, (c, v) => { c.theme.offerTab = v; }),
  },
  {
    id: 'theme.radius', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Window corners', words: 'rounded radius round',
    ...shellSlider((c) => c.theme.radius, (c, v) => { c.theme.radius = v; }, 0, 16, 1, (v) => `${v} px`),
  },
  {
    id: 'theme.cursorTheme', section: 'appearance', group: 'Pointer', scope: 'shell', label: 'Cursor theme',
    description: 'For the shell and apps. Apps that draw their own cursor use it after they restart.', words: 'mouse pointer xcursor',
    Control: CursorTheme,
  },
  {
    id: 'theme.cursorSize', section: 'appearance', group: 'Pointer', scope: 'shell', label: 'Cursor size', words: 'mouse pointer big large',
    ...shellSelect((c) => String(c.theme.cursorSize || 24), (c, v) => { c.theme.cursorSize = Number(v); }, CURSOR_SIZES),
  },
  {
    id: 'theme.clock', section: 'appearance', group: 'Clock', scope: 'shell', label: 'Time format', words: '24 hour 12 hour am pm clock',
    ...shellSelect((c) => c.theme.clock || 'auto', (c, v) => { c.theme.clock = v; },
      [['auto', `Automatic (${clockSample})`], ['24', '24-hour (15:05)'], ['12', '12-hour (3:05 PM)']]),
  },
];
