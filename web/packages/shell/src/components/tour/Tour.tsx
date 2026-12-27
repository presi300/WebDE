// The welcome tour: a few cards, each beside the part of the desktop it's
// about. What isn't there (a widget taken off the bars) is left out.

import { useState, type ReactNode } from 'react';
import { kiosk } from '@webde/client';
import { Button, Coachmark, Kbd } from '@webde/kit';
import { openSettings } from '../WebApps';
import { tour, type TourKind } from './state';

interface Stop {
  title: string;
  text: ReactNode;
  /** What it's about, as a CSS selector; without one it's in the middle. */
  at?: string;
}

const WELCOME: Record<TourKind | 'kiosk', Stop> = {
  desktop: { title: 'Welcome to WebDE', text: 'This is a Linux desktop in your browser. Its apps run on the server, so they stay open when you close this tab.' },
  phone: { title: 'Welcome to WebDE', text: 'This is a Linux desktop on your phone. Its apps run on the server, so they stay open when you leave this page.' },
  kiosk: { title: 'Welcome to WebDE', text: 'This is a Linux desktop that you can also open in a browser on your other devices, with the same apps still running.' },
};

const STOPS: Record<TourKind, readonly Stop[]> = {
  desktop: [
    { at: '.bar .menu-btn', title: 'Start an app', text: <>Search for an app, or type a command to run. Press <Kbd keys={['Alt', 'F1']} /> to open this menu from the keyboard.</> },
    { at: '.bar .task-icons', title: 'Switch between windows', text: <>Your open windows are here. To move one, drag its title bar, or hold <Kbd keys={['Alt']} /> and drag anywhere in the window.</> },
    { at: '.bar .quick-btn', title: 'Sound and connection', text: 'Change the volume and the microphone, and see how good the connection to the server is.' },
    { at: '.bar .sessions-btn', title: 'Continue on any device', text: 'A session is a desktop that keeps running on the server. Open it on another device, or start a second one here.' },
    { title: 'Make it yours', text: 'Right-click the desktop to add widgets and shortcuts, or to change the wallpaper. Right-click a bar to change what’s on it.' },
    { title: 'Use your other devices', text: 'Add a phone or another computer under Devices & login in Settings. To see this tour again, open About in Settings.' },
  ],
  phone: [
    { at: '.m-search', title: 'Start an app', text: 'Tap an app to open it, or search for one.' },
    { at: '.m-status', title: 'Quick settings', text: 'Tap this bar for the volume, the keyboard and Settings.' },
    { at: '.m-nav', title: 'Move between apps', text: 'Go back, return to the home screen, or see all open apps. To see this tour again, open About in Settings.' },
  ],
};

const isThere = (stop: Stop) => !stop.at || !!document.querySelector(stop.at);

export default function Tour({ kind }: { kind: TourKind }) {
  /** The stops there are, from when it leaves the welcome: by then all of
   * the desktop is drawn, and the count stays the same. */
  const [stops, setStops] = useState<readonly Stop[]>([]);
  /** Which stop; 0 is the welcome. */
  const [at, setAt] = useState(0);
  const end = () => tour.finish(kind);
  const start = () => { setStops(STOPS[kind].filter(isThere)); setAt(1); };
  const stop = at ? stops[at - 1] : WELCOME[kiosk ? 'kiosk' : kind];
  const last = at > 0 && at === stops.length;
  const addDevice = last && kind === 'desktop';
  return (
    <Coachmark target={stop.at ? document.querySelector(stop.at) : null} title={stop.title} onClose={end}
      step={at ? { at, of: stops.length } : undefined}
      actions={<>
        {at === 0 && <Button variant="plain" onClick={end}>Skip</Button>}
        {at > 0 && !addDevice && <Button variant="plain" onClick={() => setAt(at - 1)}>Back</Button>}
        {addDevice && <Button variant="plain" onClick={() => { end(); openSettings(undefined, 'devices.add'); }}>Add a device…</Button>}
        <Button key="next" variant="primary" data-autofocus onClick={at === 0 ? start : last ? end : () => setAt(at + 1)}>{at === 0 ? 'Show me around' : last ? 'Done' : 'Next'}</Button>
      </>}>
      {stop.text}
    </Coachmark>
  );
}
