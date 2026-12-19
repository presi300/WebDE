// Apps that want to share the screen (the ScreenCast portal). The browser has
// the dialog that says what there is to share; this one says who asks.

import { canShareScreen, type ScreenRequest, type Session } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, Dialog } from '../../kit';
import { appLabel, useApps } from './AppShortcuts';

/** Those in this session, one at a time. */
export function ScreenRequests({ s }: { s: Session }) {
  useEmitter(s);
  const r = s.screenRequests[0];
  return r ? <ScreenDialog key={r.id} s={s} r={r} /> : null;
}

function ScreenDialog({ s, r }: { s: Session; r: ScreenRequest }) {
  const apps = useApps();
  const refuse = () => s.refuseScreen(r.id);
  const can = canShareScreen();
  return (
    <Dialog title={`${r.app ? appLabel(r.app, apps) : 'An app'} wants to share your screen`} onClose={refuse}
      actions={<>
        <Button onClick={refuse}>{can ? 'Cancel' : 'Close'}</Button>
        {can && <Button variant="primary" onClick={() => s.shareScreen(r.id)}>Choose what to share</Button>}
      </>}>
      <p className="k-weak">{can
        ? 'Next, your browser asks which screen, window or tab of this device to share. To share the whole session, pick this WebDE tab.'
        : window.isSecureContext ? 'This browser can’t share a screen. Open the session in a browser on a computer.' : 'Sharing needs a secure page (HTTPS).'}</p>
    </Dialog>
  );
}
