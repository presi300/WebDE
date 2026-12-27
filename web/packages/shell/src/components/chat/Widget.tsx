// The chat on the desktop: a medium one to ask from, a large one that shows
// the last answer and goes on with it. Loaded when there is one.

import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { chat, type ChatItem, type Conversation } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, IconButton, Prose } from '@webde/kit';
import type { WidgetProps } from '../widgets/model';
import { openChat, openSettings } from '../WebApps';
import { Compose, doing, openQuestion, Question } from './parts';
import './chat.css';

/** What a sample shows. */
const SAMPLE: { c: Partial<Conversation>; items: ChatItem[] } = {
  c: { title: 'Household costs' },
  items: [{ kind: 'said', text: 'December comes to **898**. The sum is in D5, and the PDF is in Documents.' }],
};

export default function ChatWidget({ size, sample }: WidgetProps) {
  useEmitter(chat);
  // (A new one was asked for here: until something is written.)
  const [fresh, setFresh] = useState(false);
  if (!chat.on && !sample) {
    return (
      <div className="w-centre">
        <b>The chat is off</b>
        <Button size="sm" onClick={() => openSettings(undefined, 'assistants.chat')}>Open Settings</Button>
      </div>
    );
  }
  const last = sample ? undefined : chat.conversations[0];
  if (size !== 'L') return <Small last={last} />;
  // (One that can only be read can't be gone on with.)
  const c = fresh || last?.over ? undefined : last;
  const items = sample ? SAMPLE.items : c && chat.read(c.id);
  const title = sample ? SAMPLE.c.title : c?.title ?? 'Ask the assistant';
  return (
    <>
      <div className="w-row">
        <b className="w-cut">{title}</b>
        <span className="w-end w-row">
          {c && <IconButton size="sm" icon={Plus} label="New conversation" onClick={() => setFresh(true)} />}
          {(c || sample) && <Button size="sm" onClick={() => c && openChat(c.id)}>Open</Button>}
        </span>
      </div>
      <Answer id={c?.id} items={items} />
      <Compose conversation={c} worksIn={c?.works_in ?? null} rows={2} label="Message to the assistant" onAsked={() => setFresh(false)}
        placeholder={c ? 'Answer, or ask for something' : 'Ask for something'}>
        <small className="chat-where k-weak" role="status">{sample ? 'Ready' : doing(c)}</small>
      </Compose>
    </>
  );
}

function Small({ last }: { last?: Conversation }) {
  // What's asked here begins a conversation; this then says how it goes.
  const busy = last?.busy ? last : undefined;
  return (
    <>
      <div className="w-row">
        <b className="w-cut">Ask the assistant</b>
        {last && <Button className="w-end" size="sm" onClick={() => openChat(last.id)}>{last.asks ? 'Answer it' : 'Open'}</Button>}
      </div>
      <Compose conversation={busy} worksIn={null} rows={2} label="Message to the assistant" placeholder="Ask for something" onAsked={() => {}}>
        <small className="chat-where k-weak" role="status">{doing(busy)}</small>
      </Compose>
    </>
  );
}

/** The last thing it said, and its question. */
function Answer({ id, items }: { id?: string; items?: ChatItem[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const asks = openQuestion(items);
  const from = items?.findLastIndex((i) => i.kind === 'me') ?? -1;
  const said = items?.slice(from + 1).findLast((i) => i.kind === 'said' || i.kind === 'note');
  // (From the top: what it's about comes before the buttons.)
  useEffect(() => { if (asks) ref.current?.scrollTo(0, 0); }, [asks?.n]);
  return (
    <div ref={ref} className="chat-answer" tabIndex={0}>
      {asks ? null : said?.kind === 'said' ? <Prose text={said.text} /> : said?.kind === 'note' ? <p className={said.bad ? 'k-error' : 'k-weak'}>{said.text}</p> : null}
      {asks && id && <Question id={id} n={asks.n} q={asks.q} />}
    </div>
  );
}
