// Settings → Apps: pinned apps, apps every session starts with, and how
// apps run.

import { useEffect, useState } from 'react';
import { MonitorUp, Pin, X } from 'lucide-react';
import { Button, EmptyState, IconButton, List, ListItem, ReorderList, SearchField } from '../../kit';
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
      ) : <EmptyState icon={Pin} title="Nothing pinned yet">Find an app below to pin it to the bar.</EmptyState>}
      <SearchField value={q} onChange={setQ} placeholder="Find an app to pin" aria-label="Find an app to pin" />
      {found.length > 0 && (
        <List label="Apps found">
          {found.map((a) => (
            <ListItem key={a.id} media={<AppIcon name={a.icon || a.id} label={a.name} size={20} />} title={a.name} subtitle={a.exec} highlight={q}
              trailing={<Button size="sm" icon={Pin} onClick={() => pin(launcherOf(a))}>Pin</Button>} />
          ))}
        </List>
      )}
      {q.trim() && !found.length && <p className="k-weak">No installed app is called that.</p>}
    </div>
  );
}

const SESSIONS = 'In new sessions';

export const apps: SettingDef[] = [
  {
    id: 'pinned', section: 'apps', group: 'Pinned apps', scope: 'shell', layout: 'stacked', label: 'Apps in the bar',
    description: 'In the order shown here.', words: 'favourites favorites dock launcher taskbar', Control: Pinned,
  },
  {
    id: 'apps', section: 'apps', group: SESSIONS, layout: 'stacked', label: 'Apps to start',
    description: 'One command per line, run in each new session.', words: 'autostart startup login launch',
    ...serverLines('apps', 'e.g. foot'),
  },
  {
    id: 'session.xwayland', section: 'apps', group: SESSIONS, label: 'X11 apps', description: 'Run apps made for X11 through Xwayland.',
    words: 'xwayland x11 legacy', ...serverToggle('session.xwayland'),
  },
  {
    id: 'session.sharp_x11', section: 'apps', group: SESSIONS, label: 'Sharp X11 apps',
    description: 'They draw at your screen’s scale. Turn this off if some come out too small, as Windows apps may.',
    words: 'xwayland x11 blurry scale scaling hidpi dpi small tiny wine windows steam', ...serverToggle('session.sharp_x11'),
  },
  {
    id: 'session.dbus', section: 'apps', group: SESSIONS, label: 'Session D-Bus',
    description: 'Apps started through D-Bus (file managers, links, notifications) open in the session, not on the server’s desktop.',
    words: 'dbus bus', ...serverToggle('session.dbus'),
  },
  {
    id: 'session.drop_dir', section: 'apps', group: SESSIONS, label: 'Dropped files folder', description: 'Files dropped from your computer are saved here.',
    words: 'upload drag drop download directory', ...serverText('session.drop_dir'),
  },
  {
    id: 'session.screenshot_dir', section: 'apps', group: SESSIONS, label: 'Screenshots folder', description: 'Save to Pictures in the screenshot editor puts them here.',
    words: 'screen capture pictures directory print screen', ...serverText('session.screenshot_dir'),
  },
  {
    id: 'session.gpu', section: 'apps', group: SESSIONS, advanced: true, label: 'GPU acceleration', description: 'Apps hand their GPU buffers (dmabuf) to WebDE.',
    words: 'graphics dmabuf hardware acceleration opengl vulkan', ...serverToggle('session.gpu'),
  },
  {
    id: 'session.render_node', section: 'apps', group: SESSIONS, advanced: true, label: 'GPU device', description: 'Leave empty to use the first one found.',
    words: 'gpu dri graphics card', ...serverText('session.render_node', '/dev/dri/renderD128', true),
  },
  {
    id: 'session.single_instance_apps', section: 'apps', group: SESSIONS, advanced: true, layout: 'stacked', label: 'Single-instance apps',
    description: 'One per line. Apps such as browsers that reuse a copy already running: WebDE offers to close the copy on the server’s desktop first.',
    words: 'single instance browser firefox chromium electron steam', ...serverLines('session.single_instance_apps', 'firefox'),
  },
  {
    id: 'session.dbus_forward', section: 'apps', group: SESSIONS, advanced: true, layout: 'stacked', label: 'Shared D-Bus services',
    description: 'One per line. Services that must not run twice, such as the keyring, are passed to the server’s D-Bus.',
    words: 'dbus forward keyring secrets kwallet', ...serverLines('session.dbus_forward', 'org.freedesktop.secrets'),
  },
];
