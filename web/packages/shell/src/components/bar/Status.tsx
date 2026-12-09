// The status menu: the connection, its numbers, and what goes with it
// (the clipboard, streaming settings, the system monitor, Settings).

import { Activity, ClipboardPaste, Gauge, Settings as SettingsIcon } from 'lucide-react';
import { type Session } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { cls, Icon, Popover, usePopover, type LucideIcon } from '../../kit';
import { openMonitor, openSettings } from '../WebApps';
import type { ModuleProps } from './modules';

function state(s: Session | null): [string, 'up' | 'down' | 'off'] {
  if (!s) return ['No session', 'off'];
  if (s.status === 'open') return ['Connected', 'up'];
  if (s.status === 'replaced') return ['Shown in another tab', 'off'];
  return [s.status === 'connecting' ? 'Connecting…' : 'Reconnecting…', 'down'];
}

const kib = (k: number) => (k < 1024 ? `${k.toFixed(0)} KiB/s` : `${(k / 1024).toFixed(1)} MiB/s`);

export function StatusModule({ s, vertical, props }: ModuleProps) {
  useEmitter(s);
  const [anchor, toggle, close] = usePopover();
  const [text, conn] = state(s);
  const stats = !!props.stats && !vertical && conn === 'up' && s;
  return (
    <>
      <button className={cls('bar-btn', 'status-btn', !stats && 'icon', anchor && 'open')} data-popover-anchor onClick={toggle}
        title={`${text}${s?.socketName ? ` · WAYLAND_DISPLAY=${s.socketName}` : ''}`}>
        <span className={`conn-dot ${conn}`} />
        {stats && <span className="stats">{s.stats.fps} fps · {kib(s.stats.kbps)}{s.stats.video ? ' · video' : ''}</span>}
      </button>
      {anchor && <Popover anchor={anchor} onClose={close} className="status-menu" label="Connection"><StatusMenu s={s} close={close} /></Popover>}
    </>
  );
}

function StatusMenu({ s, close }: { s: Session | null; close: () => void }) {
  useEmitter(s);
  const [text, conn] = state(s);
  const n = s?.net;
  const action = (icon: LucideIcon, label: string, hint: string | null, fn: () => void, disabled = false) => (
    <button type="button" className="status-action" data-menu-item disabled={disabled} onClick={fn}>
      <Icon icon={icon} />
      <span className="status-action-text"><span>{label}</span>{hint && <small>{hint}</small>}</span>
    </button>
  );
  return (
    <div className="status-inner">
      <div className="status-head">
        <span className={`conn-dot ${conn}`} />
        <span className="status-head-text">
          <b>{text}</b>
          {s && <small>{s.name}{s.socketName ? ` · WAYLAND_DISPLAY=${s.socketName}` : ''}</small>}
        </span>
      </div>
      {s && conn === 'up' && (
        <dl className="status-stats">
          <dt>Frames</dt><dd>{s.stats.fps} fps{s.stats.video ? ' (video)' : ''}</dd>
          <dt>Received</dt><dd>{kib(s.stats.kbps)}</dd>
          {n && <><dt>Link</dt><dd>{n.bw_kbps >= 1000 ? `${(n.bw_kbps / 1000).toFixed(1)} Mbit/s` : `${n.bw_kbps} kbit/s`}</dd></>}
          {n && <><dt>Latency</dt><dd>{n.rtt_ms.toFixed(0)} ms{n.congested ? ' · congested' : ''}</dd></>}
        </dl>
      )}
      <div className="status-actions">
        {action(ClipboardPaste, 'Send the clipboard to apps', 'It’s also sent whenever this tab comes back to the front', () => { s?.syncClipboardFromBrowser(true); close(); }, !s)}
        {action(Gauge, 'Streaming settings', 'Quality, video and frame rate', () => { close(); openSettings(undefined, 'stream.own.quality'); })}
        {action(Activity, 'System monitor', null, () => { close(); openMonitor(); })}
        {action(SettingsIcon, 'Settings', null, () => { close(); openSettings(); })}
      </div>
    </div>
  );
}

