// Settings → Appearance: whether animated wallpapers move in this browser,
// the screensaver, and the login screen.

import { useState } from 'react';
import { useEmitter } from '@webde/client/react';
import { Button, Select, Tabs, TextField } from '../../kit';
import { useShell } from '../../shell/config';
import { shaderOf, withCurrent } from '../../shell/wallpapers';
import { loginScreen } from '../login/state';
import { weight, startLevel } from '../saver/motion';
import { animationPrefs, reducedMotion, type Animate } from '../saver/prefs';
import { saver } from '../saver/state';
import { setShell, shellToggle, useLabel, type Options } from './controls';
import type { SettingDef } from './model';

const ANIMATE: Options<Animate> = [['auto', 'Automatic'], ['on', 'On'], ['off', 'Off']];

function AnimateHere() {
  useEmitter(animationPrefs);
  return <Tabs label={useLabel()} value={animationPrefs.animate} options={ANIMATE.map(([value, label]) => ({ value, label }))} onChange={(v) => animationPrefs.set(v)} />;
}

const ms = (v: number) => (v < 1 ? 'under 1 ms' : `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`);

/** What the test found for the wallpaper in use, and what comes of it. */
function Speed() {
  useEmitter(animationPrefs);
  const t = useShell().theme, id = shaderOf(t.wallpaper);
  const [state, setState] = useState<'' | 'testing' | 'impossible'>('');
  if (!id) return <span className="k-weak">The wallpaper in use isn’t animated.</span>;
  const name = t.wallpapers.find((w) => w.value === t.wallpaper)?.name ?? id, took = animationPrefs.speed(id);
  const result = () => {
    if (state === 'testing') return 'Testing…';
    if (state === 'impossible') return 'This browser can’t draw animations (it has no WebGL). It shows a still picture.';
    if (reducedMotion()) return 'Your system asks for less motion, so it stays still.';
    if (took === undefined) return 'Not tested yet. Automatic tests it the first time it’s to move.';
    const level = startLevel(took), { animate } = animationPrefs;
    return `${name} is ${weight(took)} here: ${ms(took)} a frame. ${
      animate === 'off' ? 'Animation is off.'
        : level === null ? (animate === 'auto' ? 'That’s too slow, so it stays still.' : 'It may stutter.')
          : level > 0 ? 'It’s drawn with fewer pixels to keep it smooth.' : 'It runs at full quality.'}`;
  };
  const test = () => {
    setState('testing');
    // (Once that shows: the test keeps the page busy.)
    setTimeout(() => animationPrefs.measure(id).then(() => setState(''), () => setState('impossible')), 50);
  };
  return (
    <div className="set-speed">
      <span className="k-weak" role="status">{result()}</span>
      <Button disabled={state === 'testing'} onClick={test}>{took === undefined ? 'Test' : 'Test again'}</Button>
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
    description: 'It moves as the screensaver, on the login screen and while you choose a session, and stands still while you work. Automatic keeps it still on devices too slow for it.',
    words: 'motion shader live performance battery gpu', choices: ANIMATE.map(([, l]) => l), Control: AnimateHere,
  },
  {
    id: 'wallpaper.speed', section: 'appearance', group: 'Animated wallpapers', scope: 'browser', label: 'Speed on this device', layout: 'stacked',
    words: 'benchmark test performance slow heavy gpu graphics', Control: Speed,
  },
  {
    id: 'saver.minutes', section: 'appearance', group: 'Screensaver', scope: 'shell', label: 'Start after',
    description: 'Shows the wallpaper alone. Not during videos and calls, nor over a full-screen app. It doesn’t lock WebDE.',
    words: 'screensaver screen saver idle away delay timeout', choices: AFTER.map(([, l]) => l), Control: StartAfter,
  },
  {
    id: 'saver.clock', section: 'appearance', group: 'Screensaver', scope: 'shell', label: 'Show the time', words: 'screensaver screen saver clock date',
    ...shellToggle((c) => c.saver.clock, (c, v) => { c.saver.clock = v; }),
  },
  {
    id: 'login.wallpaper', section: 'appearance', group: 'Login screen', scope: 'shell', label: 'Login screen wallpaper',
    description: 'Shown on your paired devices while they’re locked.', words: 'lock screen background picture unlock', choices: ['Same as the desktop'], Control: LoginWallpaper,
  },
  {
    id: 'login.clock', section: 'appearance', group: 'Login screen', scope: 'shell', label: 'Show the time', words: 'login lock screen clock date',
    ...shellToggle((c) => c.login.clock, (c, v) => { c.login.clock = v; }),
  },
  {
    id: 'login.greeting', section: 'appearance', group: 'Login screen', scope: 'shell', label: 'Greeting', description: 'Above the password. Leave it empty for none.',
    words: 'login lock screen message text welcome', Control: Greeting,
  },
  {
    id: 'login.preview', section: 'appearance', group: 'Login screen', scope: 'shell', label: 'See how it looks',
    description: 'Devices that aren’t paired see only the plain pairing screen.', words: 'login lock screen preview try pairing',
    Control: () => <Button onClick={() => loginScreen.show(true)}>Preview</Button>,
  },
];
