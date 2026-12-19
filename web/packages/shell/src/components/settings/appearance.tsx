// Settings → Appearance: theme, colours, wallpaper, windows, clock.

import { Swatches } from '../../kit';
import { ACCENTS, useShell } from '../../shell/config';
import { BUILT_IN } from '../../shell/wallpapers';
import { animation } from './animation';
import { setShell, shellCards, shellSelect, shellSlider, shellToggle, useLabel } from './controls';
import { buttonsOf, ButtonsPreview, ThemePreview } from './previews';
import type { SettingDef } from './model';
import { Wallpaper } from './wallpaper';

function Accent() {
  const t = useShell().theme;
  return <Swatches value={t.accent} colors={ACCENTS} label={useLabel()} custom onChange={(a) => setShell((c) => { c.theme.accent = a; })} />;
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
    words: 'background desktop picture image photo colour link', choices: BUILT_IN.map((w) => w.name), Control: Wallpaper,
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
  ...animation,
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
    id: 'theme.clock', section: 'appearance', group: 'Clock', scope: 'shell', label: 'Time format', words: '24 hour 12 hour am pm clock',
    ...shellSelect((c) => c.theme.clock || 'auto', (c, v) => { c.theme.clock = v; },
      [['auto', `Automatic (${clockSample})`], ['24', '24-hour (15:05)'], ['12', '12-hour (3:05 PM)']]),
  },
];
