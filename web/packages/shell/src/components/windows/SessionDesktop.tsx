// One session's windows, with notices when the session isn't here.

import { lazy, Suspense, useCallback, type ReactNode } from 'react';
import { CircleStop, FileText, MonitorSmartphone, RotateCcw, TriangleAlert, WifiOff } from 'lucide-react';
import { type Session, manager } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, Icon, MessageCard } from '@webde/kit';
import { LayerSurface, onWindow, Override, WindowFrame } from './Windows';
import { DropToDevice } from '../dialogs/DropToDevice';
import { AssistantButton, AssistantQuestion } from '../Assistant';
import { AccessRequests } from '../dialogs/AccessRequests';
import { ScreenRequests } from '../dialogs/ScreenRequests';
import { AppShortcutsRequests } from '../dialogs/AppShortcuts';
import { lostText } from '../bar/Status';
import { overview } from '../overview/state';
import { useShell } from '../../shell/config';

// Seldom needed: loaded when first shown.
const Overview = lazy(() => import('../overview/Overview'));
const FileDialogs = lazy(() => import('../dialogs/FileDialog').then((m) => ({ default: m.FileDialogs })));

/** `notice`: shown instead of the desktop's own when the session (a window's
 * own tab) isn't in this tab. */
export function SessionDesktop({ s, shown, notice }: { s: Session; shown: boolean; notice?: ReactNode }) {
  useEmitter(s);
  useEmitter(manager);
  useEmitter(overview);
  const bars = useShell().bars.length > 0;
  // The session measures this element: it's the output the apps see.
  const ref = useCallback((el: HTMLDivElement | null) => s.setDesktop(el), [s]);
  const wins = [...s.wins.values()];
  return (
    <div ref={ref} className={`windows${shown ? '' : ' hidden'}`}>
      {/* Above every window but the one dragged (in front, and later). */}
      {s.snapPreview && (
        <div className="snap-preview" aria-hidden
          style={{ left: s.snapPreview.x, top: s.snapPreview.y, width: s.snapPreview.w, height: s.snapPreview.h, zIndex: Math.max(0, ...wins.map((w) => w.z)) }} />
      )}
      {wins.filter((w) => (w.kind === 'toplevel' || w.kind === 'web') && !w.inOwnTab).map((w) => (
        <WindowFrame key={w.id} s={s} w={w} ver={s.version} focused={w.id === s.focusedId} blocked={s.isBlocked(w)} />
      ))}
      {wins.filter((w) => w.kind === 'layer').map((w) => <LayerSurface key={w.id} s={s} w={w} />)}
      {wins.filter((w) => w.kind === 'override').map((w) => <Override key={w.id} s={s} w={w} />)}
      {notice && (s.status === 'replaced' || s.status === 'ended') ? notice : <SessionNotice s={s} />}
      {shown && overview.open && <Suspense fallback={null}><Overview s={s} /></Suspense>}
      {shown && s.fileDialogs.some((d) => !onWindow(s, d)) && <Suspense fallback={null}><FileDialogs s={s} /></Suspense>}
      {shown && s.draggedFiles && <DropToDevice files={s.draggedFiles} />}
      {shown && <AppShortcutsRequests s={s} />}
      {shown && <AssistantQuestion s={s} />}
      {/* (Without a bar to say it on.) */}
      {shown && !bars && !s.mobile && s.assistant?.on && <div className="k-panel assistant-alone"><AssistantButton s={s} /></div>}
      {shown && <AccessRequests s={s} />}
      {shown && <ScreenRequests s={s} />}
    </div>
  );
}

function SessionNotice({ s }: { s: Session }) {
  const lost = lostText(s);
  // Nothing comes, though the socket hasn't noticed yet.
  if (s.status === 'open' && lost) return <div className="session-notice"><div className="k-panel notice-pill" role="status"><Icon icon={WifiOff} size="sm" />{lost}. Reconnecting…</div></div>;
  switch (s.status) {
    case 'replaced':
      return (
        <MessageCard icon={MonitorSmartphone} tone="neutral" title={`“${s.name}” is open in another tab`}
          actions={<>
            <Button onClick={() => manager.detach(s.id)}>Close in this tab</Button>
            <Button variant="primary" onClick={() => manager.attach(s.id)}>Open here</Button>
          </>}>
          <p>A session can only be open in one tab at a time. Choose Open here to move it to this tab.</p>
        </MessageCard>
      );
    case 'ended': {
      // Its windows can come back: it was saved (or it's been started
      // again already).
      const back = !!s.crash && (manager.restorable.some((r) => r.id === s.id) || !!manager.info(s.id));
      const running = !!manager.info(s.id);
      return (
        <MessageCard icon={s.crash ? TriangleAlert : CircleStop} tone={s.crash ? 'critical' : 'neutral'}
          title={s.crash ? `“${s.name}” stopped unexpectedly` : `“${s.name}” has ended`}
          actions={<>
            {s.crash && <Button variant="plain" icon={FileText} onClick={() => window.open(`/api/logs/crashes/${encodeURIComponent(s.crash!.name)}`, '_blank')}>Crash report</Button>}
            <span className="spacer" />
            <Button variant={back ? 'secondary' : 'primary'} onClick={() => manager.detach(s.id)}>Close</Button>
            {back && <Button variant="primary" icon={RotateCcw} onClick={() => manager.restore(s.id)}>{running ? 'Reconnect' : 'Restore'}</Button>}
          </>}>
          {s.crash?.reason && <p className="k-message-reason">{s.crash.reason}</p>}
          {s.crash && <p>{running ? 'The session has been restarted.' : back ? 'Its apps were closed. Choose Restore to start the session again with the same apps and windows.' : 'Its apps were closed.'}</p>}
        </MessageCard>
      );
    }
    case 'offline':
      return <div className="session-notice"><div className="k-panel notice-pill" role="status"><Icon icon={WifiOff} size="sm" />{lost ?? 'Connection lost'}. Reconnecting…</div></div>;
    case 'connecting':
      return s.wins.size ? null : <div className="session-notice"><div className="k-panel notice-pill" role="status">Connecting to “{s.name}”…</div></div>;
    default:
      return null;
  }
}
