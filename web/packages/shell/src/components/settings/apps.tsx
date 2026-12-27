// Settings → Apps: pinned apps, apps every session starts with, and how
// apps run.

import { useEffect, useState } from 'react';
import { MonitorUp, Pin, X } from 'lucide-react';
import { Button, EmptyState, IconButton, List, ListItem, ReorderList, SearchField } from '@webde/kit';
import { useShell } from '../../shell/config';
import { addToDesktop, launcherOf, loadApps, pin } from '../bar';
import { AppIcon } from '../ui';
import { serverLines, serverText, serverToggle, setShell } from './controls';
import type { SettingDef } from './model';

function Pinned() {
  const pinned = useShell().pinned;
  const [apps, setApps] = useState<Awaited<ReturnType<typeof loadApps>>>([]);
  const [q, setQ] = useState('');
  useEffect(() => { loadApps().then(setApps); }, []);
  const found = q.trim() ? apps.filter((a) => a.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 30) : [];
  return (
    <div className="set-stack">
      {pinned.length ? (
        <ReorderList label="Pinned apps"
          onReorder={(ids) => setShell((c) => { c.pinned = ids.map((x) => c.pinned.find((p) => p.id === x)!); })}
          onRemove={(id) => setShell((c) => { c.pinned = c.pinned.filter((x) => x.id !== id); })}
          items={pinned.map((p) => ({
            id: p.id, label: p.name, detail: p.cmd, media: <AppIcon name={p.icon} label={p.name} size={20} />,
            end: <>
              <IconButton size="sm" icon={MonitorUp} label="Add to the desktop" onClick={() => addToDesktop(p)} />
              <IconButton size="sm" icon={X} label={`Unpin ${p.name}`} onClick={() => setShell((c) => { c.pinned = c.pinned.filter((x) => x.id !== p.id); })} />
            </>,
          }))} />
      ) : <EmptyState icon={Pin} title="No pinned apps">Search for an app below to pin it to the bar.</EmptyState>}
      <SearchField value={q} onChange={setQ} placeholder="Search for an app to pin" aria-label="Search for an app to pin" />
      {found.length > 0 && (
        <List label="Apps found">
          {found.map((a) => (
            <ListItem key={a.id} media={<AppIcon name={a.icon || a.id} label={a.name} size={20} />} title={a.name} subtitle={a.exec} highlight={q}
              trailing={<Button size="sm" icon={Pin} onClick={() => pin(launcherOf(a))}>Pin</Button>} />
          ))}
        </List>
      )}
      {q.trim() && !found.length && <p className="k-weak">No installed app matches.</p>}
    </div>
  );
}

export const apps: SettingDef[] = [
  {
    id: 'pinned', section: 'apps', group: 'Pinned apps', scope: 'shell', layout: 'stacked', label: 'Apps in the bar',
    description: 'Drag to change the order.', words: 'favourites favorites dock launcher taskbar', Control: Pinned,
  },
  {
    id: 'apps', section: 'apps', group: 'Startup', layout: 'stacked', label: 'Apps to start',
    description: 'These commands run when a new session starts. Enter one command per line.', words: 'autostart startup login launch',
    ...serverLines('apps', 'e.g. foot'),
  },
  {
    id: 'session.xwayland', section: 'apps', group: 'Compatibility', label: 'X11 apps', description: 'Runs apps made for X11, using Xwayland.',
    words: 'xwayland x11 legacy', ...serverToggle('session.xwayland'),
  },
  {
    id: 'session.sharp_x11', section: 'apps', group: 'Compatibility', label: 'Sharp X11 apps',
    description: 'X11 apps draw at the full resolution of your screen. Turn this off if some apps, such as Windows apps, are too small.',
    words: 'xwayland x11 blurry scale scaling hidpi dpi small tiny wine windows steam', ...serverToggle('session.sharp_x11'),
  },
  {
    id: 'session.dbus', section: 'apps', group: 'Compatibility', advanced: true, label: 'Session D-Bus',
    description: 'Gives each session its own D-Bus, so that file managers, links and notifications open in the session and not on the server’s desktop.',
    words: 'dbus bus', ...serverToggle('session.dbus'),
  },
  {
    id: 'session.drop_dir', section: 'apps', group: 'Folders', label: 'Dropped files folder', description: 'Where files that you drop onto WebDE are saved.',
    words: 'upload drag drop download directory', ...serverText('session.drop_dir'),
  },
  {
    id: 'session.screenshot_dir', section: 'apps', group: 'Folders', label: 'Screenshots folder', description: 'Where Save to Pictures in the screenshot editor saves files.',
    words: 'screen capture pictures directory print screen', ...serverText('session.screenshot_dir'),
  },
  {
    id: 'session.gpu', section: 'apps', group: 'Compatibility', advanced: true, label: 'GPU acceleration', description: 'Lets apps draw with the GPU and share the result with WebDE directly (dmabuf).',
    words: 'graphics dmabuf hardware acceleration opengl vulkan', ...serverToggle('session.gpu'),
  },
  {
    id: 'session.render_node', section: 'apps', group: 'Compatibility', advanced: true, label: 'GPU device', description: 'Leave empty to use the first GPU found.',
    words: 'gpu dri graphics card', ...serverText('session.render_node', '/dev/dri/renderD128', true),
  },
  {
    id: 'session.single_instance_apps', section: 'apps', group: 'Compatibility', advanced: true, layout: 'stacked', label: 'Single-instance apps',
    description: 'Apps that can only run once, such as browsers. If one is already open on the server’s desktop, WebDE offers to close it there first. Enter one command per line.',
    words: 'single instance browser firefox chromium electron steam', ...serverLines('session.single_instance_apps', 'firefox'),
  },
  {
    id: 'session.dbus_forward', section: 'apps', group: 'Compatibility', advanced: true, layout: 'stacked', label: 'Shared D-Bus services',
    description: 'Services that must not run twice, such as the keyring. Sessions use the ones on the server’s D-Bus. Enter one name per line.',
    words: 'dbus forward keyring secrets kwallet', ...serverLines('session.dbus_forward', 'org.freedesktop.secrets'),
  },
];
