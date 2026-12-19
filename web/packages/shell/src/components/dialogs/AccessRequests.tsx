// Apps asking whether they may do something (the Access portal), such as
// using the camera. The portal keeps the answer; Settings → Sound forgets
// the camera's.

import { useState } from 'react';
import { type AccessRequest, type Session } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, Dialog, Select } from '../../kit';
import { DeviceChoice } from '../bar/SoundDevices';
import { appLabel, useApps } from './AppShortcuts';

/** The questions in this session, one at a time. */
export function AccessRequests({ s }: { s: Session }) {
  useEmitter(s);
  const r = s.accessRequests[0];
  return r ? <AccessDialog key={r.id} s={s} r={r} /> : null;
}

function AccessDialog({ s, r }: { s: Session; r: AccessRequest }) {
  const apps = useApps();
  const [chosen, setChosen] = useState<Record<string, string>>(() => Object.fromEntries(r.choices.map((c) => [c.id, c.default])));
  return (
    <Dialog title={r.camera ? `Let ${r.app ? appLabel(r.app, apps) : 'an app'} use the camera?` : r.title} onClose={() => s.accessDone(r.id, null)}
      actions={<>
        <Button onClick={() => s.accessDone(r.id, false)}>{r.deny || 'Don’t allow'}</Button>
        <Button variant="primary" onClick={() => s.accessDone(r.id, true, chosen)}>{r.allow || 'Allow'}</Button>
      </>}>
      {r.camera ? <>
        <p className="k-weak">You can change this later in Settings → Sound.</p>
        <div className="access-choice"><span>Camera</span><DeviceChoice s={s} part="camera" label="Camera used" size="md" /></div>
      </> : <>
        {r.subtitle && <p>{r.subtitle}</p>}
        {r.body && <p className="k-weak">{r.body}</p>}
      </>}
      {r.choices.map((c) => (
        <div key={c.id} className="access-choice">
          <span>{c.label}</span>
          <Select value={chosen[c.id]} options={c.options.length ? c.options : [['true', 'Yes'], ['false', 'No']]} label={c.label} onChange={(v) => setChosen({ ...chosen, [c.id]: v })} />
        </div>
      ))}
    </Dialog>
  );
}
