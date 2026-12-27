// Whose speakers, microphone and camera the session uses: this device's, or
// those another device shares (a laptop's, for a meeting on the desktop). At
// the top of the sound controls.

import { useEffect } from 'react';
import { Laptop, Mic, Video, Volume2 } from 'lucide-react';
import { canSendCamera, manager, named, type Session, type SharedDevice, type SharedParts } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, Icon, Notice, Select, type LucideIcon } from '@webde/kit';

const canMic = () => !!navigator.mediaDevices && window.isSecureContext;

const PARTS: { part: keyof SharedParts; label: string; icon: LucideIcon }[] = [
  { part: 'speakers', label: 'Speakers', icon: Volume2 },
  { part: 'microphone', label: 'Microphone', icon: Mic },
  { part: 'camera', label: 'Camera', icon: Video },
];

/** A device that shares, with one button for all it has. */
function Offer({ s, d }: { s: Session; d: SharedDevice }) {
  const used = { speakers: s.place('speakers') === d.id, microphone: s.place('microphone') === d.id, camera: s.place('camera') === d.id };
  const mine = used.speakers || used.microphone || used.camera;
  const other = !mine && d.used_by && d.used_by.id !== s.id ? d.used_by : null;
  const use = async (parts: SharedParts) => { await s.useShared(d.id, parts); manager.refresh(); };
  return (
    <div className={cls('share-offer', mine && 'used')}>
      <Icon icon={Laptop} />
      <span className="share-offer-text">
        <b>{d.name}</b>
        <small>{mine ? `This session uses its ${named(used)}` : other ? `In use by ${other.name}` : `Shares its ${named(d)}`}</small>
      </span>
      {mine ? <Button size="sm" onClick={() => use({ microphone: false, speakers: false, camera: false })}>Stop using</Button>
        : !other && <Button size="sm" variant="primary" onClick={() => use({ microphone: d.microphone, speakers: d.speakers, camera: d.camera && s.cameraAvailable })}>Use</Button>}
    </div>
  );
}

/** Whose of one kind: a list of this device and those that share theirs. */
export function DeviceChoice({ s, part, label, size = 'sm' }: { s: Session; part: keyof SharedParts; label: string; size?: 'sm' | 'md' }) {
  const now = s.place(part);
  const own = part === 'speakers' || (part === 'camera' ? canSendCamera() : canMic());
  const options: [string, string][] = [
    ...(own || now === 'here' ? [['here', 'This device'] as [string, string]] : []),
    ...manager.sharedDevices.filter((d) => now === d.id || (d[part] && (!d.used_by || d.used_by.id === s.id))).map((d): [string, string] => [d.id, d.name]),
    ['off', 'Off'],
  ];
  // (Used, but not in the list any more: its connection was lost.)
  if (!options.some(([v]) => v === now)) options.unshift([now, s.shared?.name || 'Another device']);
  return <Select size={size} value={now} options={options} label={label} onChange={(v) => s.setPlace(part, v).then(() => manager.refresh())} />;
}

export function SoundDevices({ s }: { s: Session }) {
  useEmitter(manager);
  // What's shared now, not at the last look.
  useEffect(() => { manager.refresh(); }, []);
  const devices = manager.sharedDevices;
  const speakers = s.place('speakers'), mic = s.place('microphone');
  return (
    <div className="sound-devices">
      {devices.map((d) => <Offer key={d.id} s={s} d={d} />)}
      {PARTS.filter(({ part }) => part === 'camera' ? s.cameraAvailable : s.audioAvailable).map(({ part, label, icon }) => (
        <div key={part} className="sound-device">
          <Icon icon={icon} size="sm" />
          <span>{label}</span>
          <DeviceChoice s={s} part={part} label={label} />
        </div>
      ))}
      {!canMic() && <small className="k-weak">This device’s microphone and camera are only available over HTTPS.</small>}
      {s.audioAvailable && speakers !== 'off' && mic !== 'off' && speakers !== mic
        && <Notice title="Others may hear an echo">The speakers and the microphone are on different devices.</Notice>}
    </div>
  );
}
