// An AI assistant at work in a session (over MCP): the bar's button with
// what it did and Pause and Stop, a mark where it points, and its question
// whether it may use the user's session. The session decides and keeps all
// of it (src/session/assistant.rs); adding assistants: settings/assistants.tsx.

import { Bot, MousePointer2, Pause, Play, Square } from 'lucide-react';
import type { AssistantState, Session, Win } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, Dialog, Icon, Popover, usePopover } from '@webde/kit';
import { timeFormat, useShell } from '../shell/config';
import { useNow } from './bar/Clock';

/** It did nothing for this long (ms): it's idle. */
const IDLE_AFTER = 60_000;
/** How often to look whether it is (ms). */
const LOOK_EVERY = 10_000;

const name = (a: AssistantState) => a.name || 'An assistant';

/** What it's up to, in a few words. */
function doing(a: AssistantState, now: number): string {
  if (a.go === 'stopped') return `${name(a)} is stopped`;
  if (a.go === 'paused') return `${name(a)} is paused`;
  const last = a.log?.at(-1)?.at ?? 0;
  return now - last > IDLE_AFTER ? `${name(a)} is idle` : `${name(a)} is working`;
}

/** What that means for who watches. */
function meaning(a: AssistantState): string {
  if (a.go === 'stopped') return 'The assistant can’t see or do anything until you resume it. Its apps stay open.';
  if (a.go === 'paused') return 'The assistant is told to wait whenever it tries to do something. Its apps stay open.';
  if (!a.wait) return 'You and the assistant share one pointer and keyboard.';
  return `If you click or type, the assistant waits until you’ve been inactive for ${a.wait === 1 ? 'a second' : `${a.wait} seconds`}.`;
}

/** The button that says who works here. Only while somebody does. */
export function AssistantButton({ s, iconOnly }: { s: Session; iconOnly?: boolean }) {
  useEmitter(s);
  const now = useNow(LOOK_EVERY).getTime();
  const [anchor, toggle, close] = usePopover();
  const a = s.assistant;
  if (!a?.on) return null;
  const text = doing(a, Math.max(now, a.log?.at(-1)?.at ?? 0));
  return (
    <>
      <button className={cls('bar-btn', 'assistant-btn', iconOnly && 'icon', a.go === 'on' && 'on', anchor && 'open')} title={text} aria-label={text} onClick={toggle}>
        <Icon icon={Bot} />
        {!iconOnly && <span>{text}</span>}
      </button>
      {anchor && <Popover anchor={anchor} onClose={close} className="assistant-menu" label={text}><AssistantPanel s={s} a={a} title={text} /></Popover>}
    </>
  );
}

function AssistantPanel({ s, a, title }: { s: Session; a: AssistantState; title: string }) {
  const theme = useShell().theme;
  const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...timeFormat(theme) });
  return (
    <>
      <div className="assistant-head">
        <Icon icon={Bot} size="lg" />
        <div><b>{title}</b><small>{meaning(a)}</small></div>
      </div>
      {!!a.log?.length && (
        // (The list is laid out from its end, so it opens at the newest.)
        <ul className="assistant-log" aria-label="Recent actions" tabIndex={0}>
          {[...a.log].reverse().map((l, i) => <li key={`${l.at}-${i}`}><time>{time(l.at)}</time><span>{l.text}</span></li>)}
        </ul>
      )}
      <div className="assistant-actions">
        {a.go === 'on'
          ? <Button icon={Pause} onClick={() => s.assistantGo('paused')}>Pause</Button>
          : <Button icon={Play} onClick={() => s.assistantGo('on')}>Resume</Button>}
        {a.go !== 'stopped' && <Button variant="danger" icon={Square} onClick={() => s.assistantGo('stopped')}>Stop</Button>}
      </div>
    </>
  );
}

/** Where it last pointed, if that's in this window. */
export function AssistantMark({ s, w }: { s: Session; w: Win }) {
  const a = s.assistant;
  if (!a?.on || a.go === 'stopped' || a.at?.id !== w.id) return null;
  return (
    <div className="assistant-mark" aria-hidden style={{ left: a.at.x - (w.geo?.x ?? 0), top: a.at.y - (w.geo?.y ?? 0) }}>
      <MousePointer2 size={20} fill="currentColor" />
      <span>{name(a)}</span>
    </div>
  );
}

/** May it use this session? */
export function AssistantQuestion({ s }: { s: Session }) {
  useEmitter(s);
  const q = s.assistant?.asks;
  if (!q) return null;
  const answer = (allow: boolean) => s.assistantMay(q.n, allow);
  return (
    <Dialog key={q.n} title={`Let ${q.name} use this session?`} onClose={() => answer(false)}
      actions={<>
        <Button onClick={() => answer(false)}>Don’t allow</Button>
        <Button variant="primary" onClick={() => answer(true)}>Allow</Button>
      </>}>
      <p>{q.name} will see every window in “{s.name}” and can click and type in them. Access ends when you stop it, or after 15 minutes without activity. You and the assistant share one pointer and keyboard.</p>
    </Dialog>
  );
}
