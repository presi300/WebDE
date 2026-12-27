// Settings → Appearance: theme, colours, wallpaper, windows, clock.

import { manager } from '@webde/client';
import { useEmitter } from '@webde/client/react';

import { Button, Tabs } from '@webde/kit';
import { useShell } from '../../shell/config';
import { panels, type Translucent } from '../../shell/panels';
import { BUILT_IN_SCHEMES } from '../../shell/schemes';
import { BUILT_IN } from '../../shell/wallpapers';
import { animation } from './animation';
import { shellCards, shellSelect, shellSlider, shellToggle, useLabel, type Options } from './controls';
import { buttonsOf, ButtonsPreview } from './previews';
import type { SettingDef } from './model';
import { AppFont, IconTheme } from './fonts';
import { Accent, ColorScheme } from './scheme';
import { Wallpaper } from './wallpaper';

const clockSample = new Date(2000, 0, 1, 15, 5).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Said when WebDE leaves the GTK apps' colours alone. */
function GtkManaged() {
  useEmitter(manager);
  const s = manager.active;
  return s ? <GtkManagedIn s={s} /> : null;
}

function GtkManagedIn({ s }: { s: NonNullable<typeof manager.active> }) {
  useEmitter(s);
  return s.gtkManaged ? <div className="k-setting-reason">GTK apps keep their own colours, because another program (such as Stylix or Home Manager) manages their gtk.css file.</div> : null;
}

const TRANSLUCENT: Options<Translucent> = [['auto', 'Automatic'], ['on', 'On'], ['off', 'Off']];

function PanelsHere() {
  useEmitter(panels);
  return <Tabs label={useLabel()} value={panels.choice(useShell().theme)} options={TRANSLUCENT.map(([value, label]) => ({ value, label }))} onChange={(v) => panels.choose(v)} />;
}

/** Said when Automatic has made them solid. */
function PanelsNote() {
  useEmitter(panels);
  if (!panels.gaveUp(useShell().theme)) return null;
  return (
    <div className="set-again">
      <span className="k-setting-reason">Panels are solid now because this browser couldn’t keep up.</span>
      <Button size="sm" onClick={() => panels.choose('auto')}>Try again</Button>
    </div>
  );
}

export const appearance: SettingDef[] = [
  {
    id: 'theme.scheme', section: 'appearance', group: 'Colours', scope: 'shell', label: 'Colour scheme', layout: 'stacked',
    words: 'theme dark mode light mode night color palette base16 stylix', choices: ['Dark', 'Light', ...Object.values(BUILT_IN_SCHEMES).map((s) => s.name)], Control: ColorScheme,
  },
  {
    id: 'theme.accent', section: 'appearance', group: 'Colours', scope: 'shell', label: 'Accent colour', description: 'Used for buttons, switches and selections. Choosing a colour scheme also changes the accent.',
    words: 'color highlight tint', Control: Accent,
  },
  {
    id: 'theme.wallpaper', section: 'appearance', group: 'Wallpaper', scope: 'shell', label: 'Wallpaper', layout: 'stacked',
    words: 'background desktop picture image photo colour link', choices: BUILT_IN.map((w) => w.name), Control: Wallpaper,
  },
  {
    id: 'theme.blur', section: 'appearance', group: 'Effects', scope: 'browser', label: 'Translucent panels',
    description: 'Gives bars, menus and All windows a frosted-glass look. Automatic switches to solid panels if this browser is too slow.', words: 'blur glass transparency transparent effects performance slow gpu',
    choices: TRANSLUCENT.map(([, l]) => l), Control: PanelsHere, Note: PanelsNote,
  },
  {
    id: 'theme.animations', section: 'appearance', group: 'Effects', scope: 'shell', label: 'Animations',
    description: 'Animates windows, menus and panels. Always off when your system asks for reduced motion.', words: 'motion effects transitions reduce',
    ...shellToggle((c) => c.theme.animations !== false, (c, v) => { c.theme.animations = v; }),
  },
  ...animation,
  {
    id: 'theme.buttonStyle', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Window button style', layout: 'stacked',
    description: 'How the minimize, maximize and close buttons look.', words: 'titlebar controls circles traffic lights icons',
    ...shellCards((c) => c.theme.buttonStyle, (c, v) => { c.theme.buttonStyle = v; }, [{ value: 'icons', label: 'Icons' }, { value: 'circles', label: 'Coloured circles' }],
      { columns: 2, preview: (style, c) => <ButtonsPreview buttons={{ ...buttonsOf(c.theme), style }} label={style === 'icons' ? 'Window buttons as icons' : 'Window buttons as coloured circles'} /> }),
  },
  {
    id: 'theme.buttons', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Window button placement', layout: 'stacked',
    description: 'Which end of the title bar the buttons are on. The app’s icon goes at the other end.', words: 'titlebar controls side left right',
    ...shellCards((c) => c.theme.buttons, (c, v) => { c.theme.buttons = v; }, [{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }],
      { columns: 2, preview: (placement, c) => <ButtonsPreview buttons={{ ...buttonsOf(c.theme), placement }} label={`Window buttons on the ${placement}`} /> }),
  },
  {
    id: 'theme.titleAlign', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Window title', description: 'The title is always centred when the window buttons are on the left.', words: 'titlebar centre center align',
    ...shellSelect((c) => c.theme.titleAlign || 'left', (c, v) => { c.theme.titleAlign = v; }, [['left', 'On the left'], ['center', 'Centred']]),
  },
  {
    id: 'theme.titleDoubleClick', section: 'appearance', group: 'Windows', advanced: true, scope: 'shell', label: 'Double-clicking a title bar', words: 'titlebar',
    ...shellSelect((c) => c.theme.titleDoubleClick || 'maximize', (c, v) => { c.theme.titleDoubleClick = v; },
      [['maximize', 'Maximizes'], ['minimize', 'Minimizes'], ['none', 'Does nothing']]),
  },
  {
    id: 'theme.snap', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Snap windows to screen edges',
    description: 'Drag a window to a side to fill half the screen, to a corner to fill a quarter, or to the top to maximize it.', words: 'tile tiling half quarter aero snapping',
    ...shellToggle((c) => c.theme.snap !== false, (c, v) => { c.theme.snap = v; }),
  },
  {
    id: 'theme.offerTab', section: 'appearance', group: 'Windows', advanced: true, scope: 'shell', label: 'Offer full-screen apps their own tab',
    description: 'Shows a short prompt when an app goes full screen. You can also open any window in its own tab from its menu.', words: 'browser tab game fullscreen window prompt popup',
    ...shellToggle((c) => c.theme.offerTab !== false, (c, v) => { c.theme.offerTab = v; }),
  },
  {
    id: 'theme.radius', section: 'appearance', group: 'Windows', scope: 'shell', label: 'Window corners', words: 'rounded radius round',
    ...shellSlider((c) => c.theme.radius, (c, v) => { c.theme.radius = v; }, 0, 16, 1, (v) => `${v} px`),
  },
  {
    id: 'theme.terminals', section: 'appearance', group: 'Colours', advanced: true, scope: 'shell', label: 'Apply the colour scheme to terminals',
    description: 'Open terminals change immediately. The settings of your terminal app aren’t modified.', words: 'terminal console theme color scheme foot kitty konsole ansi',
    ...shellToggle((c) => c.theme.terminals, (c, v) => { c.theme.terminals = v; }),
  },
  {
    id: 'theme.apps', section: 'appearance', group: 'Colours', advanced: true, scope: 'shell', label: 'Apply the colour scheme to GTK and KDE apps',
    description: 'Takes effect the next time an app opens. GTK apps also keep these colours in your other desktops.', words: 'gtk kde qt libadwaita gnome theme color scheme', Note: GtkManaged,
    ...shellToggle((c) => c.theme.apps, (c, v) => { c.theme.apps = v; }),
  },
  {
    id: 'theme.iconTheme', section: 'appearance', group: 'Apps', scope: 'shell', label: 'Icon theme', description: 'Used inside apps, and for apps in the bars and menus.',
    words: 'icon theme papirus breeze adwaita', Control: IconTheme,
  },
  {
    id: 'theme.appFont', section: 'appearance', group: 'Apps', scope: 'shell', label: 'App font', description: 'Used by GTK 4 apps. WebDE’s own font is under Fonts & cursors.',
    words: 'font typeface text size gtk', Control: AppFont,
  },
  {
    id: 'theme.clock', section: 'appearance', group: 'Clock', scope: 'shell', label: 'Time format', words: '24 hour 12 hour am pm clock',
    ...shellSelect((c) => c.theme.clock || 'auto', (c, v) => { c.theme.clock = v; },
      [['auto', `Automatic (${clockSample})`], ['24', '24-hour (15:05)'], ['12', '12-hour (3:05 PM)']]),
  },
];
