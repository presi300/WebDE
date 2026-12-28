// Authentication prompts from apps (polkit: "authentication is required
// to…"), asked here because WebDE is the session's authentication agent.

import { useEffect, useId, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { manager, Emitter, toasts } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, Dialog, MessageIcon, Select, TextField } from '@webde/kit';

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
  /** Counts the questions asked: the same words again are a new one. */
  asked: number;
  /** What to type (null: wait). */
  prompt: string | null;
  echo: boolean;
  error: string;
  info: string;
}

/** The agent's state on the server. */
export const auth = new (class extends Emitter {
  /** The server's count of changes, as last heard. (Not `version`: that's
   * the Emitter's own count.) */
  private seen = 0;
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
          const r = await fetch(`/api/auth/wait/${this.seen}`, { headers: { 'X-WebDE': '1' } });
          if (!r.ok) throw new Error(String(r.status));
          const d = await r.json();
          // (Lower than before if the server restarted.)
          this.seen = d.version;
          Object.assign(this, { registered: d.registered, status: d.status, requests: d.requests });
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
      .catch((e) => toasts.show(`Couldn’t send the password: ${e.message || e}`, 6000, 'critical'));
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
  return <AuthDialog key={r.id} r={r} />;
}

function AuthDialog({ r }: { r: AuthRequest }) {
  const [text, setText] = useState('');
  const [sent, setSent] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const formId = useId();
  // A new question: ready for typing again.
  useEffect(() => { setSent(false); setText(''); }, [r.asked, r.prompt, r.error]);
  // (Once the field is enabled: a disabled one doesn't take the focus.)
  const ready = !!r.prompt && !sent;
  useEffect(() => { if (ready) input.current?.focus(); }, [ready, r.asked]);
  const insecure = !window.isSecureContext;
  const session = r.session ? manager.info(r.session)?.name : null;
  const cancel = () => auth.answer(r.id, { cancel: true });
  return (
    <Dialog title="Authentication required" size="sm" className="auth-dialog" onClose={cancel}
      actions={<>
        <Button onClick={cancel}>Cancel</Button>
        <Button type="submit" form={formId} variant="primary" disabled={!ready}>Authenticate</Button>
      </>}>
      <form id={formId} className="auth-form" onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        setSent(true);
        auth.answer(r.id, { response: text });
      }}>
        <div className="auth-head">
          <MessageIcon icon={ShieldCheck} tone="accent" />
          <p className="auth-message">{r.message}</p>
        </div>
        {session && <p className="k-weak">Requested by an app in “{session}”.</p>}
        {r.command && <code className="auth-command">{r.command}</code>}
        {r.users.length > 1 ? (
          <div className="auth-row"><span className="k-weak">User</span>
            <Select label="User" value={r.user} options={r.users.map((u) => [u, u] as const)} onChange={(u) => auth.answer(r.id, { user: u })} />
          </div>
        ) : <div className="auth-row k-weak">User <b>{r.user}</b></div>}
        <TextField ref={input} type={r.echo ? 'text' : 'password'} autoFocus data-autofocus value={text} disabled={!ready}
          aria-label={r.prompt ? r.prompt.replace(/:\s*$/, '') : 'Password'} invalid={!!r.error}
          placeholder={r.prompt ? r.prompt.replace(/:\s*$/, '') : 'Waiting…'} autoComplete="current-password" onChange={setText} />
        {r.error && <p className="k-error">{r.error}</p>}
        {r.info && <p className="k-weak">{r.info}</p>}
        {insecure && <p className="k-error">This page isn’t encrypted, so others on the network could read the password. Open WebDE over HTTPS instead.</p>}
        <small className="k-weak auth-action">{r.action}</small>
      </form>
    </Dialog>
  );
}
