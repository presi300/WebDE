// Settings → Fonts & cursors: the shell's text, and the pointer.

import { useEffect, useState } from 'react';
import { Select } from '../../kit';
import { useShell } from '../../shell/config';
import { setShell, shellSelect, shellSlider, useLabel, type Options } from './controls';
import type { SettingDef } from './model';

const FONTS: Options<string> = [
  ['', 'System'], ['Inter', 'Inter'], ['Cantarell', 'Cantarell'], ['Noto Sans', 'Noto Sans'], ['Roboto', 'Roboto'],
  ['Ubuntu', 'Ubuntu'], ['Fira Sans', 'Fira Sans'], ['IBM Plex Sans', 'IBM Plex Sans'], ['serif', 'Serif'], ['ui-monospace, monospace', 'Monospace'],
];

const CURSOR_SIZES: Options<string> = [['16', 'Small (16)'], ['24', 'Normal (24)'], ['32', 'Large (32)'], ['48', 'Larger (48)'], ['64', 'Huge (64)']];

function CursorTheme() {
  const t = useShell().theme;
  const [themes, setThemes] = useState<string[]>([]);
  useEffect(() => { fetch('/api/cursor-themes').then((r) => r.json()).then(setThemes, () => {}); }, []);
  return <Select value={t.cursorTheme || ''} label={useLabel()} options={[['', 'Browser default'], ...themes.map((n) => [n, n] as const)]}
    onChange={(v) => setShell((c) => { c.theme.cursorTheme = v; })} />;
}

export const fonts: SettingDef[] = [
  {
    id: 'theme.fontSize', section: 'fonts', group: 'Text', scope: 'shell', label: 'Text size', words: 'font size scale zoom bigger smaller',
    ...shellSlider((c) => c.theme.fontSize, (c, v) => { c.theme.fontSize = v; }, 11, 18, 1, (v) => `${v} px`),
  },
  {
    id: 'theme.fontFamily', section: 'fonts', group: 'Text', scope: 'shell', label: 'Font', description: 'For the shell. Apps use their own.',
    words: 'typeface',
    ...shellSelect((c) => c.theme.fontFamily || '', (c, v) => { c.theme.fontFamily = v; }, FONTS),
  },
  {
    id: 'theme.cursorTheme', section: 'fonts', group: 'Pointer', scope: 'shell', label: 'Cursor theme',
    description: 'For the shell and apps. Apps that draw their own cursor use it after they restart.', words: 'mouse pointer xcursor',
    Control: CursorTheme,
  },
  {
    id: 'theme.cursorSize', section: 'fonts', group: 'Pointer', scope: 'shell', label: 'Cursor size', words: 'mouse pointer big large',
    ...shellSelect((c) => String(c.theme.cursorSize || 24), (c, v) => { c.theme.cursorSize = Number(v); }, CURSOR_SIZES),
  },
];
