// Settings → Appearance: whether animated wallpapers move in this browser,
// the screensaver, and the login screen.

import { useState } from 'react';
import { useEmitter } from '@webde/client/react';
import { Button, Select, Slider, Tabs, TextField } from '../../kit';
import { useShell } from '../../shell/config';
import { shaderOf, SPEEDS, speedOf, withCurrent } from '../../shell/wallpapers';
import { loginScreen } from '../login/state';
import { animationPrefs, reducedMotion, type Animate } from '../saver/prefs';
import { ShaderMistake } from '../saver/shaders';
import { sources } from '../saver/sources';
import { saver } from '../saver/state';
import { setShell, shellToggle, useLabel, type Options } from './controls';
import type { SettingDef } from './model';
import { comesOfIt, frameTime, heaviness } from './speed';

const ANIMATE: Options<Animate> = [['auto', 'Automatic'], ['on', 'On'], ['off', 'Off']];

function AnimateHere() {
  useEmitter(animationPrefs);
  return <Tabs label={useLabel()} value={animationPrefs.animate} options={ANIMATE.map(([value, label]) => ({ value, label }))} onChange={(v) => animationPrefs.set(v)} />;
}

/** How fast the wallpaper in use moves. It does for a moment when that's
 * changed, to see it. */
function Pace() {
  const t = useShell().theme, label = useLabel();
  if (!shaderOf(t.wallpaper)) return <span className="k-weak">The current wallpaper isn’t animated.</span>;
  return (
    <Slider value={speedOf(t.wallpapers, t.wallpaper)} min={SPEEDS.min} max={SPEEDS.max} step={0.1} label={label} format={(v) => `${v.toFixed(1)}×`} onChange={(v) => {
      setShell(({ theme }) => { theme.wallpapers = theme.wallpapers.map((w) => (w.value === theme.wallpaper ? { ...w, speed: v === 1 ? undefined : v } : w)); });
      saver.peek();
    }} />
  );
}

/** What the test found for the wallpaper in use, and what comes of it. */
function Speed() {
  useEmitter(animationPrefs);
  const t = useShell().theme, id = shaderOf(t.wallpaper);
  const [state, setState] = useState('');
  if (!id) return <span className="k-weak">The current wallpaper isn’t animated.</span>;
  const name = t.wallpapers.find((w) => w.value === t.wallpaper)?.name ?? id, took = animationPrefs.speed(id);
  const unsafe = animationPrefs.isUnsafe(id);
  const result = () => {
    if (state === 'testing') return 'Testing…';
    if (unsafe) return `${name} crashed this browser’s graphics, so a still picture is shown instead.`;
    if (state) return state;
    if (reducedMotion()) return 'The wallpaper stays still because your system asks for reduced motion.';
    if (took === undefined) return 'Not tested yet. Automatic runs a test before the wallpaper first moves.';
    return `${name} is ${heaviness(took)} on this device: ${frameTime(took)}. ${comesOfIt(took, animationPrefs.animate)}`;
  };
  const test = () => {
    setState('testing');
    if (unsafe) animationPrefs.trust(id);
    // (Once that shows: the test keeps the page busy.)
    setTimeout(() => sources.load(id).then(() => animationPrefs.measure(id)).then(() => setState(''), (e) => setState(
      e instanceof ShaderMistake ? `${name} contains an error, so a still picture is shown instead. Edit the shader to see the error.` : `${name} can’t be shown on this device: ${e.message || e}`)), 50);
  };
  return (
    <div className="set-speed">
      <span className="k-weak" role="status">{result()}</span>
      <Button disabled={state === 'testing'} onClick={test}>{took === undefined && !unsafe ? 'Test' : 'Test again'}</Button>
    </div>
  );
}

const AFTER: [string, string][] = [['0', 'Never'], ['2', '2 minutes'], ['5', '5 minutes'], ['10', '10 minutes'], ['30', '30 minutes']];

function StartAfter() {
  const now = String(useShell().saver.minutes);
  // (Another number, from the system's defaults: as it is.)
  const options = AFTER.some(([v]) => v === now) ? AFTER : [...AFTER, [now, `${now} minutes`] as [string, string]];
  return (
    <div className="set-inline">
      <Select value={now} label={useLabel()} options={options} onChange={(v) => setShell((c) => { c.saver.minutes = Number(v); })} />
      <Button onClick={() => saver.start()}>Try it</Button>
    </div>
  );
}

function LoginWallpaper() {
  const { theme, login } = useShell();
  // (One removed from the saved ones since: it's still in use here.)
  const options: [string, string][] = [['', 'Same as the desktop'], ...withCurrent(theme.wallpapers, login.wallpaper).map((w): [string, string] => [w.value, w.name])];
  return <Select value={login.wallpaper} label={useLabel()} options={options} onChange={(v) => setShell((c) => { c.login.wallpaper = v; })} />;
}

/** Room for a short sentence, on one line of most screens. */
const GREETING_MAX = 60;

function Greeting() {
  return <TextField value={useShell().login.greeting} maxLength={GREETING_MAX} aria-label={useLabel()} onCommit={(v) => setShell((c) => { c.login.greeting = v.trim(); })} />;
}

export const animation: SettingDef[] = [
  {
    id: 'wallpaper.animate', section: 'appearance', group: 'Animated wallpapers', scope: 'browser', label: 'Animate the wallpaper',
    description: 'The wallpaper moves in the screensaver, on the login screen and while you choose a session. It stays still while you work. Automatic turns animation off on devices that are too slow.',
    words: 'motion shader live performance battery gpu', choices: ANIMATE.map(([, l]) => l), Control: AnimateHere,
  },
  {
    id: 'wallpaper.pace', section: 'appearance', group: 'Animated wallpapers', scope: 'shell', label: 'Animation speed',
    description: 'Applies to the current wallpaper on all your devices. 1× is the original speed.',
    words: 'speed slow down slower faster animation motion', Control: Pace,
  },
  {
    id: 'wallpaper.speed', section: 'appearance', group: 'Animated wallpapers', scope: 'browser', label: 'Performance on this device', layout: 'stacked',
    words: 'benchmark test performance slow heavy gpu graphics', Control: Speed,
  },
  {
    id: 'saver.minutes', section: 'appearance', group: 'Screensaver', scope: 'shell', label: 'Start after',
    description: 'Hides everything but the wallpaper. Doesn’t start during videos, calls or full-screen apps, and doesn’t lock WebDE.',
    words: 'screensaver screen saver idle away delay timeout', choices: AFTER.map(([, l]) => l), Control: StartAfter,
  },
  {
    id: 'saver.clock', section: 'appearance', group: 'Screensaver', scope: 'shell', label: 'Show the time', words: 'screensaver screen saver clock date',
    ...shellToggle((c) => c.saver.clock, (c, v) => { c.saver.clock = v; }),
  },
  {
    id: 'login.wallpaper', section: 'appearance', group: 'Login screen', scope: 'shell', label: 'Login screen wallpaper',
    description: 'Shown on paired devices while they’re locked.', words: 'lock screen background picture unlock', choices: ['Same as the desktop'], Control: LoginWallpaper,
  },
  {
    id: 'login.clock', section: 'appearance', group: 'Login screen', scope: 'shell', label: 'Show the time', words: 'login lock screen clock date',
    ...shellToggle((c) => c.login.clock, (c, v) => { c.login.clock = v; }),
  },
  {
    id: 'login.greeting', section: 'appearance', group: 'Login screen', scope: 'shell', label: 'Greeting', description: 'Shown above the password field. Leave empty for no greeting.',
    words: 'login lock screen message text welcome', Control: Greeting,
  },
  {
    id: 'login.preview', section: 'appearance', group: 'Login screen', scope: 'shell', label: 'Preview the login screen',
    description: 'Devices that aren’t paired only see the plain pairing screen.', words: 'login lock screen preview try pairing',
    Control: () => <Button onClick={() => loginScreen.show(true)}>Preview</Button>,
  },
];
