// Whose speakers and microphone the session uses: this device's, or those
// another device shares (a laptop's, for a meeting on the desktop). At the
// top of the sound controls.

import { useEffect } from 'react';
import { Laptop, Mic, Volume2 } from 'lucide-react';
import { manager, type Session, type SharedDevice, type SharedParts } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, Icon, Notice, Select, type LucideIcon } from '../../kit';

const canMic = () => !!navigator.mediaDevices && window.isSecureContext;

const PARTS: { part: keyof SharedParts; label: string; icon: LucideIcon }[] = [
  { part: 'speakers', label: 'Speakers', icon: Volume2 },
  { part: 'microphone', label: 'Microphone', icon: Mic },
];

/** "microphone and speakers", of those a device shares or that are used. */
const named = (p: SharedParts) => [p.microphone && 'microphone', p.speakers && 'speakers'].filter(Boolean).join(' and ');

/** A device that shares, with one button for all it has. */
function Offer({ s, d }: { s: Session; d: SharedDevice }) {
  const used = { speakers: s.place('speakers') === d.id, microphone: s.place('microphone') === d.id };
  const mine = used.speakers || used.microphone;
  const other = !mine && d.used_by && d.used_by.id !== s.id ? d.used_by : null;
  const use = async (parts: SharedParts) => { await s.useShared(d.id, parts); manager.refresh(); };
  return (
    <div className={cls('share-offer', mine && 'used')}>
      <Icon icon={Laptop} />
      <span className="share-offer-text">
        <b>{d.name}</b>
        <small>{mine ? `Using its ${named(used)}` : other ? `In use by ${other.name}` : `Shares its ${named(d)}`}</small>
      </span>
      {mine ? <Button size="sm" onClick={() => use({ microphone: false, speakers: false })}>Stop using</Button>
        : !other && <Button size="sm" variant="primary" onClick={() => use({ microphone: d.microphone, speakers: d.speakers })}>Use</Button>}
    </div>
  );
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
      {PARTS.map(({ part, label, icon }) => {
        const now = s.place(part);
        const options: [string, string][] = [
          ...(part === 'speakers' || canMic() || now === 'here' ? [['here', 'This device'] as [string, string]] : []),
          ...devices.filter((d) => now === d.id || (d[part] && (!d.used_by || d.used_by.id === s.id))).map((d): [string, string] => [d.id, d.name]),
          ['off', 'Off'],
        ];
        // (Used, but not in the list any more: its connection was lost.)
        if (!options.some(([v]) => v === now)) options.unshift([now, s.shared?.name || 'Another device']);
        return (
          <div key={part} className="sound-device">
            <Icon icon={icon} size="sm" />
            <span>{label}</span>
            <Select size="sm" value={now} options={options} label={`${label} used`} onChange={(v) => s.setPlace(part, v).then(() => manager.refresh())} />
          </div>
        );
      })}
      {!canMic() && <small className="k-weak">This device’s microphone needs a secure page (HTTPS).</small>}
      {speakers !== 'off' && mic !== 'off' && speakers !== mic
        && <Notice title="Others may hear an echo">The speakers and the microphone are on different devices.</Notice>}
    </div>
  );
}
