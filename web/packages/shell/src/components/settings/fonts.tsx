// Settings → Fonts & cursors: the shell's text, and the pointer.

import { useEffect } from 'react';
import { Select } from '@webde/kit';
import { useShell } from '../../shell/config';
import { setShell, shellSelect, shellSlider, useLabel, type Options } from './controls';
import { useKept } from './kept';
import type { SettingDef } from './model';

const FONTS: Options<string> = [
  ['', 'System'], ['Inter', 'Inter'], ['Cantarell', 'Cantarell'], ['Noto Sans', 'Noto Sans'], ['Roboto', 'Roboto'],
  ['Ubuntu', 'Ubuntu'], ['Fira Sans', 'Fira Sans'], ['IBM Plex Sans', 'IBM Plex Sans'], ['serif', 'Serif'], ['ui-monospace, monospace', 'Monospace'],
];

const CURSOR_SIZES: Options<string> = [['16', 'Small (16)'], ['24', 'Normal (24)'], ['32', 'Large (32)'], ['48', 'Larger (48)'], ['64', 'Huge (64)']];

/** Points, as other desktops give apps' text. */
const APP_FONT_SIZES: Options<string> = ['8', '9', '10', '11', '12', '13', '14', '16', '18'].map((n) => [n, `${n} pt`] as const);

/** What's installed on the server, of what `/api/<what>` lists (nothing, if it can't say: an error isn't a list). */
function useInstalled(what: 'cursor-themes' | 'icon-themes' | 'fonts') {
  const [names, setNames] = useKept<string[]>(what, []);
  useEffect(() => { fetch(`/api/${what}`).then((r) => (r.ok ? r.json() : [])).then(setNames, () => {}); }, [what, setNames]);
  return names;
}

/** The names to choose from, the one in use among them even if it's gone. */
const withCurrent = (none: string, names: string[], current: string): Options<string> =>
  [['', none], ...(current && !names.includes(current) ? [[current, current] as const] : []), ...names.map((n) => [n, n] as const)];

function CursorTheme() {
  const t = useShell().theme;
  return <Select value={t.cursorTheme || ''} label={useLabel()} options={withCurrent('Browser default', useInstalled('cursor-themes'), t.cursorTheme)}
    onChange={(v) => setShell((c) => { c.theme.cursorTheme = v; })} />;
}

export function IconTheme() {
  const t = useShell().theme;
  return <Select value={t.iconTheme} label={useLabel()} options={withCurrent('Each app’s own', useInstalled('icon-themes'), t.iconTheme)}
    onChange={(v) => setShell((c) => { c.theme.iconTheme = v; })} />;
}

export function AppFont() {
  const t = useShell().theme;
  const size = String(t.appFontSize);
  return <>
    <Select value={t.appFont} label={useLabel()} options={withCurrent('Each app’s own', useInstalled('fonts'), t.appFont)}
      onChange={(v) => setShell((c) => { c.theme.appFont = v; })} />
    {t.appFont && <Select value={size} label="App font size" options={APP_FONT_SIZES.some(([v]) => v === size) ? APP_FONT_SIZES : [[size, `${size} pt`], ...APP_FONT_SIZES]}
      onChange={(v) => setShell((c) => { c.theme.appFontSize = Number(v); })} />}
  </>;
}

export const fonts: SettingDef[] = [
  {
    id: 'theme.fontSize', section: 'fonts', group: 'Text', scope: 'shell', label: 'Text size', words: 'font size scale zoom bigger smaller',
    ...shellSlider((c) => c.theme.fontSize, (c, v) => { c.theme.fontSize = v; }, 11, 18, 1, (v) => `${v} px`),
  },
  {
    id: 'theme.fontFamily', section: 'fonts', group: 'Text', scope: 'shell', label: 'Font', description: 'Used by WebDE itself. Apps use their own fonts.',
    words: 'typeface',
    ...shellSelect((c) => c.theme.fontFamily || '', (c, v) => { c.theme.fontFamily = v; }, FONTS),
  },
  {
    id: 'theme.cursorTheme', section: 'fonts', group: 'Pointer', scope: 'shell', label: 'Cursor theme',
    description: 'Used by WebDE and by apps. Apps that draw their own cursor change after they restart.', words: 'mouse pointer xcursor',
    Control: CursorTheme,
  },
  {
    id: 'theme.cursorSize', section: 'fonts', group: 'Pointer', scope: 'shell', label: 'Cursor size', words: 'mouse pointer big large',
    ...shellSelect((c) => String(c.theme.cursorSize || 24), (c, v) => { c.theme.cursorSize = Number(v); }, CURSOR_SIZES),
  },
];
