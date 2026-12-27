// What the chat's window and its widget are both made of: what's in a
// conversation, its open question, and the field to write in.

import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Send, Square } from 'lucide-react';
import { chat, toasts, type ChatItem, type ChatQuestion, type Conversation } from '@webde/client';
import { Button, cls, Prose, TextArea, type ButtonVariant } from '@webde/kit';

const TITLES: Record<string, string> = {
  webde: 'Let the assistant use apps in WebDE?',
  execute: 'Let the assistant run this command?',
  edit: 'Let the assistant change this file?',
  delete: 'Let the assistant delete this file?',
  move: 'Let the assistant move this file?',
  read: 'Let the assistant read this file?',
  search: 'Let the assistant search here?',
  fetch: 'Let the assistant open this address?',
};
const ANSWERED: Record<string, string> = {
  allow_once: 'Allowed once', allow_always: 'Always allowed', reject_once: 'Not allowed', reject_always: 'Never allowed', cancelled: 'Not answered',
};

type Option = ChatQuestion['options'][number];

/** Our words for the plain answers. The program's for the others, which say
 * what "always" is about, and where it means something else by them. */
function optionLabel(o: Option, all: Option[]) {
  const alone = all.filter((x) => x.kind === o.kind).length === 1;
  return alone && o.kind === 'allow_once' ? 'Allow once' : alone && o.kind === 'reject_once' ? 'Don’t allow' : o.name;
}

/** It wants to be allowed something. `n`: its place in the conversation. */
export function Question({ id, n, q }: { id: string; n: number; q: ChatQuestion }) {
  const about = q.about ?? [];
  // (Often it's the command itself.)
  const words = q.text && !about.includes(q.text) ? q.text : '';
  if (q.answer !== null) {
    return <p className="chat-did">{ANSWERED[q.answer] ?? 'Answered'}: {q.what === 'webde' ? 'apps in WebDE' : about.length ? <code>{about.join(' ')}</code> : words}</p>;
  }
  const look = (o: Option): ButtonVariant | undefined => (o === q.options.find((x) => x.kind === 'allow_once') ? 'primary' : undefined);
  return (
    <div className="chat-question" role="group" aria-label={TITLES[q.what] ?? 'Let the assistant do this?'}>
      <b>{TITLES[q.what] ?? 'Let the assistant do this?'}</b>
      {q.what === 'webde' && <p>The assistant opens apps in its own session. They have access to all your files.</p>}
      {words && <p>{words}</p>}
      {about.map((a) => <pre key={a} tabIndex={0}>{a}</pre>)}
      <div className="chat-options">{q.options.map((o) => <Button key={o.id} variant={look(o)} onClick={() => chat.answer(id, n, o.id)}>{optionLabel(o, q.options)}</Button>)}</div>
    </div>
  );
}

type Did = Extract<ChatItem, { kind: 'did' }>;

/** Things it did in a row, as one: "Used Calc: 6 steps". */
export function Steps({ steps, appName }: { steps: Did[]; appName: (id: string) => string }) {
  const last = steps.at(-1)!;
  const step = (d: Did) => <>{d.text}{d.state === 'failed' && <span className="chat-failed"> (failed)</span>}</>;
  if (steps.length === 1) return <p className="chat-did">{step(last)}</p>;
  const apps = [...new Set(steps.flatMap((d) => (d.app ? [appName(d.app)] : [])))];
  const used = apps.length ? `Used ${apps.length > 1 ? `${apps.slice(0, -1).join(', ')} and ${apps.at(-1)}` : apps[0]}: ` : '';
  return (
    <details className="chat-did">
      <summary>{used}{steps.length} steps{last.state === 'now' && `. Current step: ${last.text}`}</summary>
      <ul>{steps.map((d, i) => <li key={i}>{step(d)}</li>)}</ul>
    </details>
  );
}

/** Everything but steps, which go together (`Steps`). */
export function Item({ id, n, item }: { id: string; n: number; item: Exclude<ChatItem, Did> }) {
  switch (item.kind) {
    case 'me': return <div className="chat-me">{item.text}</div>;
    case 'said': return <Prose text={item.text} />;
    case 'ask': return <Question id={id} n={n} q={item} />;
    case 'note': return <p className={cls('chat-note', item.bad && 'k-error')} role={item.bad ? 'alert' : undefined}>{item.text}</p>;
  }
}

/** The question that waits, if one does. */
export function openQuestion(items: ChatItem[] | undefined) {
  const n = items?.findIndex((i) => i.kind === 'ask' && i.answer === null) ?? -1;
  return n < 0 ? null : { n, q: items![n] as ChatQuestion };
}

/** Write something, and Send or Stop. `conversation`: which it goes on with;
 * none: it begins one, and `onAsked` hears which. */
export function Compose({ conversation: c, worksIn, onAsked, rows, placeholder, label, children, ref }: {
  conversation?: Conversation;
  worksIn: string | null;
  onAsked: (id: string) => void;
  rows: number;
  placeholder: string;
  label: string;
  /** Beside the buttons. */
  children?: ReactNode;
  ref?: Ref<HTMLTextAreaElement>;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const ready = chat.connected && !sending && !c?.busy && !!text.trim();
  const send = async () => {
    if (!ready) return;
    setSending(true);
    try {
      const id = await chat.ask(text.trim(), c?.id ?? null, worksIn);
      if (alive.current) { setText(''); onAsked(id); }
    } catch (e: any) {
      toasts.show(`Couldn’t send the message: ${e?.message || e}`, 6000, 'critical');
    }
    if (alive.current) setSending(false);
  };
  return (
    <div className="chat-compose">
      <TextArea ref={ref} value={text} rows={rows} onChange={setText} onEnter={send} placeholder={placeholder} label={label} />
      <div className="chat-compose-row">
        {children}
        {c?.busy && <Button variant="danger" icon={Square} disabled={c.stopping} onClick={() => chat.stop(c.id)}>{c.stopping ? 'Stopping…' : 'Stop'}</Button>}
        {!c?.busy && <Button variant="primary" icon={Send} disabled={!ready} onClick={send}>Send</Button>}
      </div>
    </div>
  );
}

/** What it's up to, in a few words. */
export function doing(c: Conversation | undefined): string {
  if (!chat.connected) return 'Connecting…';
  if (!c) return 'Ready';
  if (c.stopping) return 'Stopping…';
  if (c.asks) return 'Waiting for your answer';
  return c.busy ? 'Working…' : 'Ready';
}
