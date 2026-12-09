// One session's windows, with notices when the session isn't here.

import { useCallback } from 'react';
import { type Session, manager } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { LayerSurface, Override, WindowFrame } from './Windows';
import { FileDialogs } from './FileDialog';

export function SessionDesktop({ s, shown }: { s: Session; shown: boolean }) {
  useEmitter(s);
  useEmitter(manager);
  // The session measures this element: it's the output the apps see.
  const ref = useCallback((el: HTMLDivElement | null) => s.setDesktop(el), [s]);
  const wins = [...s.wins.values()];
  return (
    <div ref={ref} className={`windows${shown ? '' : ' hidden'}`}>
      {wins.filter((w) => w.kind === 'toplevel' || w.kind === 'web').map((w) => (
        <WindowFrame key={w.id} s={s} w={w} ver={s.version} focused={w.id === s.focusedId} blocked={s.isBlocked(w)} />
      ))}
      {wins.filter((w) => w.kind === 'layer').map((w) => <LayerSurface key={w.id} s={s} w={w} />)}
      {wins.filter((w) => w.kind === 'override').map((w) => <Override key={w.id} s={s} w={w} />)}
      <SessionNotice s={s} />
      {shown && <FileDialogs s={s} />}
    </div>
  );
}

function SessionNotice({ s }: { s: Session }) {
  switch (s.status) {
    case 'replaced':
      return (
        <div className="session-notice blocking">
          <div className="panel notice-card">
            <h2>“{s.name}” is open in another tab</h2>
            <p>The session keeps running there. Bring it back to show it here again.</p>
            <div className="row">
              <button className="primary" onClick={() => manager.attach(s.id)}>Bring it here</button>
              <button onClick={() => manager.detach(s.id)}>Close in this tab</button>
            </div>
          </div>
        </div>
      );
    case 'ended': {
      // Its windows can come back: it was saved (or it's been started
      // again already).
      const back = !!s.crash && (manager.restorable.some((r) => r.id === s.id) || !!manager.info(s.id));
      return (
        <div className="session-notice blocking">
          <div className="panel notice-card">
            <h2>{s.crash ? `“${s.name}” stopped unexpectedly` : `“${s.name}” has ended`}</h2>
            {s.crash?.reason && <p>{s.crash.reason}</p>}
            <div className="row">
              {s.crash && <button onClick={() => window.open(`/api/logs/crashes/${encodeURIComponent(s.crash!.name)}`, '_blank')}>Crash report</button>}
              {back && <button className="primary" onClick={() => manager.restore(s.id)}>{manager.info(s.id) ? 'Reconnect' : 'Restore'}</button>}
              <button className={back ? '' : 'primary'} onClick={() => manager.detach(s.id)}>Close</button>
            </div>
          </div>
        </div>
      );
    }
    case 'offline':
      return <div className="session-notice"><div className="panel notice-pill">Connection lost — reconnecting…</div></div>;
    case 'connecting':
      return s.wins.size ? null : <div className="session-notice"><div className="panel notice-pill">Connecting to “{s.name}”…</div></div>;
    default:
      return null;
  }
}
