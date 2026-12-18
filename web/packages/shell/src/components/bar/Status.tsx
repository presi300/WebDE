// The status menu: the connection, its numbers, and what goes with it
// (the clipboard, streaming settings, the system monitor, Settings).

import { Activity, ClipboardPaste, Gauge, Settings as SettingsIcon } from 'lucide-react';
import { LOST_AFTER, type Session } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { cls, Icon, Popover, Stats, StatusDot, usePopover, type LucideIcon } from '../../kit';
import { openMonitor, openSettings } from '../WebApps';
import { SlowNotice, slowNow, slowTitle } from '../Slowdown';
import type { ModuleProps } from './modules';

type Conn = 'up' | 'down' | 'off';
const CONN_TONE = { up: 'ok', down: 'critical', off: 'idle' } as const;

/** How long, briefly: "12 s", "3 min", "2 h 5 min". */
function howLong(ms: number) {
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

/** The connection has been lost for a while (not just a blip): since
 * when, in words. */
export function lostText(s: Session): string | null {
  const ms = s.lostFor();
  return ms >= LOST_AFTER && s.status !== 'replaced' && s.status !== 'ended' ? `Connection lost for ${howLong(ms)}` : null;
}

/** The session's connection, in words and as up, down or off. */
export function connection(s: Session | null): [string, Conn] {
  if (!s) return ['No session', 'off'];
  const lost = lostText(s);
  if (lost) return [lost, 'down'];
  if (s.status === 'open') return ['Connected', 'up'];
  if (s.status === 'replaced') return ['Shown in another tab', 'off'];
  return [s.status === 'connecting' ? 'Connecting…' : 'Reconnecting…', 'down'];
}

/** The connection's dot: it warns while something slows the session down. */
export function ConnDot({ s, className }: { s: Session | null; className?: string }) {
  const [text, conn] = connection(s), slow = slowNow(s);
  return <StatusDot tone={slow ? 'warning' : CONN_TONE[conn]} label={slow ? `${text}. ${slowTitle(slow, s)}` : text} showLabel={false} className={className} />;
}

const kib = (k: number) => (k < 1024 ? `${k.toFixed(0)} KiB/s` : `${(k / 1024).toFixed(1)} MiB/s`);

export function StatusModule({ s, vertical, props }: ModuleProps) {
  useEmitter(s);
  const [anchor, toggle, close] = usePopover();
  const [text, conn] = connection(s);
  const slow = slowNow(s);
  const stats = !!props.stats && !vertical && conn === 'up' && s;
  return (
    <>
      <button className={cls('bar-btn', 'status-btn', !stats && 'icon', anchor && 'open')} onClick={toggle}
        title={`${text}${slow ? `. ${slowTitle(slow, s)}` : ''}${s?.socketName ? ` · WAYLAND_DISPLAY=${s.socketName}` : ''}`}>
        <ConnDot s={s} />
        {stats && <span className="stats">{s.stats.fps} fps · {kib(s.stats.kbps)}{s.stats.video ? ' · video' : ''}</span>}
      </button>
      {anchor && <Popover anchor={anchor} onClose={close} className="status-menu" label="Connection"><StatusMenu s={s} close={close} /></Popover>}
    </>
  );
}

function StatusMenu({ s, close }: { s: Session | null; close: () => void }) {
  useEmitter(s);
  const [text, conn] = connection(s);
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
        <ConnDot s={s} className="status-head-dot" />
        <span className="status-head-text">
          <b>{text}</b>
          {s && <small>{s.name}{s.socketName ? ` · WAYLAND_DISPLAY=${s.socketName}` : ''}</small>}
        </span>
      </div>
      <SlowNotice s={s} />
      {s && conn === 'up' && (
        <Stats items={[
          { label: 'Frames', value: `${s.stats.fps} fps${s.stats.video ? ' (video)' : ''}` },
          { label: 'Received', value: kib(s.stats.kbps) },
          ...(n ? [
            { label: 'Link', value: n.bw_kbps >= 1000 ? `${(n.bw_kbps / 1000).toFixed(1)} Mbit/s` : `${n.bw_kbps} kbit/s` },
            { label: 'Latency', value: `${n.rtt_ms.toFixed(0)} ms${n.congested ? ' · congested' : ''}` },
          ] : []),
        ]} />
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

