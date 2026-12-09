// One session's windows, with notices when the session isn't here.

import { useCallback, type ReactNode } from 'react';
import { CircleStop, FileText, MonitorSmartphone, RotateCcw, TriangleAlert, WifiOff } from 'lucide-react';
import { type Session, manager } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, Icon, type LucideIcon } from '../kit';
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

/** A card over the session's windows: what happened, and what to do. */
function NoticeCard({ icon, tone, title, children, actions }: {
  icon: LucideIcon; tone: 'neutral' | 'critical'; title: string; children?: ReactNode; actions: ReactNode;
}) {
  return (
    <div className="session-notice blocking">
      <div className="k-panel notice-card" role="alertdialog" aria-label={title}>
        <span className={cls('notice-icon', tone === 'critical' && 'critical')}><Icon icon={icon} size={22} /></span>
        <h2>{title}</h2>
        {children}
        <div className="notice-actions">{actions}</div>
      </div>
    </div>
  );
}

function SessionNotice({ s }: { s: Session }) {
  switch (s.status) {
    case 'replaced':
      return (
        <NoticeCard icon={MonitorSmartphone} tone="neutral" title={`“${s.name}” is open in another tab`}
          actions={<>
            <Button onClick={() => manager.detach(s.id)}>Close in this tab</Button>
            <Button variant="primary" onClick={() => manager.attach(s.id)}>Bring it here</Button>
          </>}>
          <p>It keeps running there. Bring it here to use it in this tab instead.</p>
        </NoticeCard>
      );
    case 'ended': {
      // Its windows can come back: it was saved (or it's been started
      // again already).
      const back = !!s.crash && (manager.restorable.some((r) => r.id === s.id) || !!manager.info(s.id));
      const running = !!manager.info(s.id);
      return (
        <NoticeCard icon={s.crash ? TriangleAlert : CircleStop} tone={s.crash ? 'critical' : 'neutral'}
          title={s.crash ? `“${s.name}” stopped unexpectedly` : `“${s.name}” has ended`}
          actions={<>
            {s.crash && <Button variant="plain" icon={FileText} onClick={() => window.open(`/api/logs/crashes/${encodeURIComponent(s.crash!.name)}`, '_blank')}>Crash report</Button>}
            <span className="spacer" />
            <Button variant={back ? 'secondary' : 'primary'} onClick={() => manager.detach(s.id)}>Close</Button>
            {back && <Button variant="primary" icon={RotateCcw} onClick={() => manager.restore(s.id)}>{running ? 'Reconnect' : 'Restore'}</Button>}
          </>}>
          {s.crash?.reason && <p className="notice-reason">{s.crash.reason}</p>}
          {s.crash && <p>{running ? 'It has been started again.' : back ? 'Its apps were closed. Restore starts it again, with the apps and windows it had.' : 'Its apps were closed.'}</p>}
        </NoticeCard>
      );
    }
    case 'offline':
      return <div className="session-notice"><div className="k-panel notice-pill" role="status"><Icon icon={WifiOff} size="sm" />Connection lost. Reconnecting…</div></div>;
    case 'connecting':
      return s.wins.size ? null : <div className="session-notice"><div className="k-panel notice-pill" role="status">Connecting to “{s.name}”…</div></div>;
    default:
      return null;
  }
}
