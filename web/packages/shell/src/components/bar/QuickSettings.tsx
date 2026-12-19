// Quick settings: one panel for what's changed often (sound, the
// microphone, Do not disturb, streaming quality, the session, logging
// out). In the bar on a desktop, pulled down from the top on a phone.

import { useState } from 'react';
import {
  Activity, BellOff, Camera, ClipboardPaste, Keyboard, Maximize, Mic, MicOff, Minimize, Power, Settings as SettingsIcon, Volume2, VolumeX,
} from 'lucide-react';
import { manager, streamPrefs, toasts, type Quality, type Session } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, IconButton, Popover, SliderRow, Tabs, ToggleTile, usePopover, type LucideIcon } from '../../kit';
import { logOut } from '../../shell/logout';
import { SessionList } from './Sessions';
import { RunningApps } from './Tray';
import { ConnDot, connection } from './Status';
import type { ModuleProps } from './modules';
import { SlowNotice, slowNow, slowTitle } from '../Slowdown';
import { NotificationList, quiet } from '../Notifications';
import { live, Live, Mixer, ScreenShared, SpeakerIcon } from './Sound';
import { QUALITY } from '../settings/streamChoices';
import { screenshot } from '../screenshot/state';
import { openMonitor, openSettings } from '../WebApps';

const kib = (k: number) => (k < 1024 ? `${k.toFixed(0)} KiB/s` : `${(k / 1024).toFixed(1)} MiB/s`);

type Part = 'sound' | 'apps' | 'sessions' | 'notices';

/** The panel. `phone`: the phone's sheet (bigger tiles, the on-screen
 * keyboard always offered, notifications as a part). */
export function QuickPanel({ s, close, phone }: { s: Session; close: () => void; phone?: boolean }) {
  useEmitter(s);
  useEmitter(quiet);
  useEmitter(streamPrefs);
  const [part, setPart] = useState<Part | null>(null);
  const [text, conn] = connection(s);
  const fs = !!document.fullscreenElement;
  const quality: Quality = streamPrefs.prefs?.quality ?? s.net?.prefs?.quality ?? 'auto';
  /** A setting that's on or off (`on`), or an action (`on` null). */
  const tile = (on: boolean | null, icon: LucideIcon, label: string, act: () => void, disabled = false) => (
    <ToggleTile key={label} className={phone ? 'm-tile' : 'quick-tile'} on={on ?? undefined} icon={icon} label={label} disabled={disabled} onChange={act}
      state={on === null ? undefined : disabled ? 'Not available' : on ? 'On' : 'Off'} />
  );
  /** Actions: tiles on a phone, buttons in the head on a desktop. */
  const actions: { icon: LucideIcon; label: string; act: () => void }[] = [
    { icon: ClipboardPaste, label: 'Paste to apps', act: () => { s.syncClipboardFromBrowser(true); close(); } },
    { icon: Activity, label: 'Monitor', act: () => { openMonitor(); close(); } },
    ...(phone ? [{ icon: Camera, label: 'Screenshot', act: () => { close(); screenshot.start(); } }] : []),
    { icon: SettingsIcon, label: 'Settings', act: () => { openSettings(); close(); } },
    ...(manager.canLogout ? [{ icon: Power, label: 'Log out', act: () => { close(); logOut(); } }] : []),
  ];
  const partButton = (p: Part, label: string) => (
    <Button size={phone ? 'md' : 'sm'} active={part === p} aria-expanded={part === p} onClick={() => setPart(part === p ? null : p)}>{label}</Button>
  );
  return (
    <div className={cls('quick', phone && 'phone')}>
      <div className="quick-head">
        <ConnDot s={s} />
        <span className="quick-head-text">
          <b>{text}</b>
          <small className="k-weak">{s.name}{conn === 'up' ? ` · ${s.stats.fps} fps · ${kib(s.stats.kbps)}` : ''}</small>
        </span>
        {!phone && (
          <span className="quick-head-actions">
            {actions.map((a) => <IconButton key={a.label} icon={a.icon} label={a.label} onClick={a.act} />)}
          </span>
        )}
      </div>
      <SlowNotice s={s} />
      <div className={phone ? 'm-tiles' : 'quick-tiles'}>
        {tile(s.place('speakers') !== 'off', s.place('speakers') !== 'off' ? Volume2 : VolumeX, 'Sound', () => s.toggleAudio(), !s.audioAvailable)}
        {tile(s.place('microphone') !== 'off', s.place('microphone') !== 'off' ? Mic : MicOff, 'Microphone', () => s.toggleMic(), !s.audioAvailable || (!navigator.mediaDevices && s.place('microphone') === 'off'))}
        {tile(quiet.on, BellOff, 'Do not disturb', () => quiet.set(!quiet.on))}
        {tile(fs, fs ? Minimize : Maximize, 'Full screen', () => {
          if (fs) document.exitFullscreen().catch(() => {});
          else document.documentElement.requestFullscreen?.().catch(() => toasts.show('Full screen isn’t available here.', 5000, 'critical'));
          close();
        })}
        {(phone || navigator.maxTouchPoints > 0) && tile(s.vkbd, Keyboard, 'Keyboard', () => { s.showKeyboard(!s.vkbd); close(); })}
        {phone && actions.map((a) => tile(null, a.icon, a.label, a.act))}
      </div>
      {s.audioAvailable && s.mixer?.output && (
        <SliderRow className="quick-volume" label="Volume" value={Math.min(100, s.mixer.output.volume)} format={(v) => `${Math.round(v)}%`}
          muted={s.mixer.output.mute} onMute={(m) => s.setVolume('sink', { mute: m })}
          onChange={(v) => s.setVolume('sink', { volume: v, mute: false })} />
      )}
      <div className="quick-quality">
        <div className="quick-quality-head">
          <span>Streaming quality</span>
          <Button size="sm" variant="plain" onClick={() => { close(); openSettings(undefined, 'stream.own.quality'); }}>More settings</Button>
        </div>
        <Tabs size="sm" full value={quality} label="Streaming quality" options={QUALITY.map((q) => ({ value: q.value, label: q.value === 'auto' ? 'Auto' : q.value === 'low' ? 'Saver' : q.label }))}
          onChange={(v) => streamPrefs.update({ quality: v })} />
      </div>
      <div className="quick-parts">
        {(s.audioAvailable || s.cameraAvailable) && partButton('sound', 'Sound')}
        {partButton('apps', 'Running apps')}
        {partButton('sessions', 'Sessions')}
        {phone && partButton('notices', `Notifications${s.notificationList.length ? ` (${s.notificationList.length})` : ''}`)}
      </div>
      {part === 'sound' && <div className="quick-part"><Mixer s={s} /></div>}
      {part === 'apps' && <div className="quick-part"><RunningApps s={s} /></div>}
      {part === 'sessions' && <div className="quick-part"><SessionList close={close} /></div>}
      {part === 'notices' && <div className="quick-part"><NotificationList s={s} close={close} /></div>}
    </div>
  );
}

/** Bar widget: the connection and the sound at a glance; opens the panel.
 * Scroll on it to change the volume. */
export function QuickModule({ s, vertical }: ModuleProps) {
  useEmitter(s);
  useEmitter(quiet);
  const [anchor, toggle, close] = usePopover();
  const [text] = connection(s);
  const slow = slowNow(s);
  const out = s?.audioAvailable ? s.mixer?.output : undefined;
  const silent = s?.place('speakers') === 'off';
  const muted = silent || !!out?.mute;
  const sound = !s?.audioAvailable ? '' : silent ? 'not playing here' : out ? (out.mute ? 'muted' : `${Math.round(out.volume)}%`) : '';
  return (
    <>
      {s && <ScreenShared s={s} vertical={vertical} />}
      <button className={cls('bar-btn', 'quick-btn', anchor && 'open')} onClick={toggle} disabled={!s}
        title={`Quick settings\n${text}${slow ? `. ${slowTitle(slow, s)}` : ''}${sound ? ` · Sound ${sound}` : ''}${s ? live(s).map((m) => ` · ${m.label}`).join('') : ''}${quiet.on ? ' · Do not disturb' : ''}`}
        onWheel={(e) => {
          if (!s || !out) return;
          const v = Math.max(0, Math.min(100, Math.round((out.volume + (e.deltaY < 0 ? 5 : -5)) / 5) * 5));
          if (v !== out.volume || out.mute) s.setVolume('sink', { volume: v, ...(out.mute ? { mute: false } : {}) });
        }}>
        <ConnDot s={s} />
        {s?.audioAvailable && <SpeakerIcon level={out?.volume ?? 100} muted={muted} size={17} />}
        {s && <Live s={s} vertical={vertical} />}
        {quiet.on && <BellOff size={15} aria-label="Do not disturb" />}
      </button>
      {anchor && s && <Popover anchor={anchor} onClose={close} className="quick-popover" label="Quick settings"><QuickPanel s={s} close={close} /></Popover>}
    </>
  );
}
