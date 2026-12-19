// The login screen: what a paired device that's locked shows until it has
// the password. The wallpaper, the time and a greeting, as set in Settings →
// Appearance. (A device that isn't paired gets the plain PairingScreen in
// Devices.tsx, which knows nothing of these.)

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, PasswordError, returnFocusToApp, type Me } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { applyTheme, Button, cls, TextField } from '../../kit';
import { useShell } from '../../shell/config';
import { wallpaperCss } from '../../shell/wallpapers';
import { BigTime } from '../saver/BigTime';
import { saver } from '../saver/state';
import { loginScreen, wallpaperNow } from './state';
import './login.css';

/** `me`: who's locked out; `onUnlocked`: draw the desktop (it fades in once
 * that's done). Without them, only Settings' preview can be shown. */
export function LoginHost({ me, onUnlocked }: { me?: Me; onUnlocked?: () => Promise<void> }) {
  useEmitter(loginScreen);
  return loginScreen.phase === 'off' ? null : createPortal(<Login me={me} onUnlocked={onUnlocked} />, document.body);
}

function Login({ me, onUnlocked }: { me?: Me; onUnlocked?: () => Promise<void> }) {
  const cfg = useShell(), { preview } = loginScreen, leaving = loginScreen.phase === 'leaving';
  useEmitter(saver);
  useLayoutEffect(() => applyTheme(cfg.theme), [cfg.theme]);
  const ref = useRef<HTMLDivElement>(null);
  // The keyboard stays here, also when an app's window behind a preview is
  // focused.
  useEffect(() => {
    if (leaving) return;
    const el = ref.current!, field = () => el.querySelector('input')!.focus({ preventScroll: true });
    const back = (e: FocusEvent) => { if (!el.contains(e.target as Node)) field(); };
    field();
    document.addEventListener('focusin', back);
    return () => { document.removeEventListener('focusin', back); returnFocusToApp(el); };
  }, [leaving]);
  const wallpaper = wallpaperNow(cfg);
  return (
    <div ref={ref} className={cls('login', leaving && 'leaving')} inert={leaving} data-overlay={leaving ? undefined : ''}
      role={preview ? 'dialog' : 'main'} aria-modal={preview || undefined} aria-label={preview ? 'Preview of the login screen' : 'Login screen'}
      style={{ background: saver.drawn === wallpaper ? 'none' : wallpaperCss(wallpaper) }}
      onKeyDown={(e) => { if (preview && e.key === 'Escape') { e.stopPropagation(); loginScreen.leave(); } }}>
      <div className="login-shade" />
      <div className="login-top">{cfg.login.clock && <BigTime />}</div>
      <div className="login-bottom">
        {cfg.login.greeting && <p className="login-greeting">{cfg.login.greeting}</p>}
        <Password me={me} onUnlocked={onUnlocked} />
        {preview && <Button className="login-close" onClick={() => loginScreen.leave()}>Close the preview</Button>}
      </div>
    </div>
  );
}

function Password({ me, onUnlocked }: { me?: Me; onUnlocked?: () => Promise<void> }) {
  const [pw, setPw] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retryAt, setRetryAt] = useState(me?.retry_at ?? 0);
  const [now, setNow] = useState(Date.now() / 1000);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, []);
  const wait = Math.max(0, Math.ceil(retryAt - now));
  const field = useRef<HTMLInputElement>(null);
  const unlock = async () => {
    if (loginScreen.preview) { loginScreen.leave(); return; }
    if (!pw || busy || wait > 0) return;
    setBusy(true);
    setError('');
    try {
      await api.unlock(pw);
    } catch (e: any) {
      if (e instanceof PasswordError) {
        // (Too many wrong ones: it has to be paired again.)
        if (e.unpaired) { location.reload(); return; }
        if (e.retryAt) setRetryAt(e.retryAt);
        setError(e.message + (e.left !== undefined ? ` ${e.left} ${e.left === 1 ? 'try' : 'tries'} left before this device is logged out.` : ''));
      } else setError(String(e?.message || e));
      setPw('');
      setBusy(false);
      field.current?.focus(); // (the button had it, if it was clicked)
      return;
    }
    await onUnlocked?.();
  };
  return (
    <form className="k-panel login-password" onSubmit={(e) => { e.preventDefault(); unlock(); }}>
      <div className="login-password-row">
        <TextField ref={field} type="password" autoComplete={loginScreen.preview ? 'off' : 'current-password'} placeholder="WebDE password" aria-label="WebDE password"
          value={pw} invalid={!!error} onChange={setPw} />
        <Button type="submit" variant="primary" disabled={!loginScreen.preview && (busy || !pw || wait > 0)}>Unlock</Button>
      </div>
      <div role="status">{wait > 0 ? <p className="k-error">Too many wrong passwords. Try again in {wait} s.</p> : error && <p className="k-error">{error}</p>}</div>
    </form>
  );
}
