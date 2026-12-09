// Authentication prompts from apps (polkit: "authentication is required
// to…"), asked here because WebDE is the session's authentication agent.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { manager, Emitter, toasts } from '@webde/client';
import { useEmitter } from '@webde/client/react';

export interface AuthRequest {
  id: number;
  action: string;
  message: string;
  icon: string;
  /** pkexec's command line. */
  command: string;
  users: string[];
  user: string;
  /** The WebDE session that asked, if one did. */
  session: string | null;
  /** What to type (null: wait). */
  prompt: string | null;
  echo: boolean;
  error: string;
  info: string;
}

/** The agent's state on the server. */
export const auth = new (class extends Emitter {
  version = 0;
  registered = false;
  status = '';
  requests: AuthRequest[] = [];
  private running = false;

  /** Follow the server's prompts (long polling). */
  start() {
    if (this.running) return;
    this.running = true;
    const loop = async () => {
      for (;;) {
        try {
          const r = await fetch(`/api/auth/wait/${this.version}`, { headers: { 'X-WebDE': '1' } });
          if (!r.ok) throw new Error(String(r.status));
          const d = await r.json();
          // The server restarted: its count started again.
          if (d.version < this.version) this.version = 0;
          Object.assign(this, { version: d.version, registered: d.registered, status: d.status, requests: d.requests });
          this.changed();
        } catch {
          await new Promise((res) => setTimeout(res, 3000));
        }
      }
    };
    loop();
  }

  async answer(id: number, body: { response?: string; user?: string; cancel?: boolean }) {
    await fetch(`/api/auth/${id}`, { method: 'POST', headers: { 'X-WebDE': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => { if (!r.ok) throw new Error(`${r.status} ${r.statusText}`); })
      .catch((e) => toasts.show(`Couldn't send the answer: ${e.message || e}`, 6000));
  }
})();

/** The first prompt for this tab: from a session shown here, or from no
 * session (asked of every tab). */
function mine(): AuthRequest | undefined {
  return auth.requests.find((r) => !r.session || manager.sessions.has(r.session));
}

export function AuthHost() {
  useEmitter(auth);
  useEmitter(manager);
  useEffect(() => auth.start(), []);
  const r = mine();
  if (!r) return null;
  return createPortal(<AuthDialog key={r.id} r={r} />, document.body);
}

function AuthDialog({ r }: { r: AuthRequest }) {
  const [text, setText] = useState('');
  const [sent, setSent] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // A new question: ready for typing again.
  useEffect(() => { setSent(false); setText(''); input.current?.focus(); }, [r.prompt, r.error]);
  const insecure = !window.isSecureContext;
  const session = r.session ? manager.info(r.session)?.name : null;
  const cancel = () => auth.answer(r.id, { cancel: true });
  return (
    <div className="dialog-backdrop">
      <form className="dialog panel auth-dialog" onSubmit={(e) => {
        e.preventDefault();
        if (!r.prompt || sent) return;
        setSent(true);
        auth.answer(r.id, { response: text });
      }} onKeyDown={(e) => { if (e.key === 'Escape') cancel(); }}>
        <div className="auth-head">
          <span className="auth-lock">🔒</span>
          <div>
            <h3>Authentication required</h3>
            {session && <small className="muted">from “{session}”</small>}
          </div>
        </div>
        <p className="auth-message">{r.message}</p>
        {r.command && <code className="auth-command">{r.command}</code>}
        {r.users.length > 1 ? (
          <label className="auth-row">As
            <select value={r.user} onChange={(e) => auth.answer(r.id, { user: e.target.value })}>
              {r.users.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </label>
        ) : <div className="auth-row muted">As <b>{r.user}</b></div>}
        <input ref={input} type={r.echo ? 'text' : 'password'} autoFocus value={text} disabled={!r.prompt || sent}
          placeholder={r.prompt ? r.prompt.replace(/:\s*$/, '') : 'Waiting…'} autoComplete="current-password"
          onChange={(e) => setText(e.target.value)} />
        {r.error && <p className="auth-error">{r.error}</p>}
        {r.info && <p className="muted">{r.info}</p>}
        {insecure && <p className="auth-error">This page isn't encrypted (plain HTTP): the password crosses the network readable. Use HTTPS.</p>}
        <small className="muted auth-action">{r.action}</small>
        <div className="dialog-buttons">
          <button type="button" onClick={cancel}>Cancel</button>
          <button type="submit" className="primary" disabled={!r.prompt || sent}>Authenticate</button>
        </div>
      </form>
    </div>
  );
}
