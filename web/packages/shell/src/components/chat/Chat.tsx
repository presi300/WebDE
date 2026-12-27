// The chat's window: the conversations, and the one that's open. The
// conversations are the server's (client/src/chat.ts); what the assistant
// does in a session is shown there too (components/Assistant.tsx).

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Bot, Eye, MessageSquare, MessagesSquare, Plus, Trash2 } from 'lucide-react';
import { chat, manager, type ChatItem, type Session, type Win } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, EmptyState, IconButton, NavList, Select, SidebarLayout, StatusDot, Toolbar } from '@webde/kit';
import { appLook, useInstalledApps } from '../monitor/data';
import { confirmDialog, openMenu } from '../ui';
import { openSettings } from '../WebApps';
import { Compose, doing, Item, openQuestion, Steps } from './parts';
import './chat.css';

/** Scrolled up less than this (px), it still follows what's new. */
const AT_END = 40;

export default function Chat({ s, w }: { s: Session; w: Win }) {
  useEmitter(chat);
  useEmitter(manager);
  const props = w.web?.props as { conversation?: string; at?: number } | undefined;
  // (The last one, unless another is asked for. Null: a new one.)
  const [open, setOpen] = useState<string | null>(() => props?.conversation ?? chat.conversations[0]?.id ?? null);
  useEffect(() => { if (props?.conversation) setOpen(props.conversation); }, [props?.at]);
  const c = chat.get(open);
  if (!chat.on) {
    return (
      <EmptyState icon={Bot} title="The chat is off" action={<Button variant="primary" onClick={() => openSettings(undefined, 'assistants.chat')}>Open Settings</Button>}>
        To use the chat, turn on assistants and choose a chat program in Settings.
      </EmptyState>
    );
  }
  const items = chat.conversations.map((x) => ({
    id: x.id, label: x.title, title: x.title, icon: MessageSquare,
    badge: x.asks ? <StatusDot tone="warning" label="Waiting for your answer" showLabel={false} /> : x.busy ? <StatusDot tone="accent" label="Working" showLabel={false} /> : undefined,
  }));
  const fresh = <Button icon={Plus} onClick={() => setOpen(null)}>New conversation</Button>;
  const remove = async () => {
    if (c && await confirmDialog(`Delete “${c.title}”?`, 'The conversation is deleted from all browsers. Changes the assistant made aren’t undone.', 'Delete', true)) {
      chat.remove(c.id);
      setOpen(null);
    }
  };
  return (
    <SidebarLayout className="chat"
      sidebar={<NavList items={items} value={c?.id ?? ''} label="Conversations" onChange={setOpen} header={fresh} />}
      toolbar={<Toolbar className="chat-bar" label="Conversation"
        start={<>
          <IconButton className="chat-list-btn" icon={MessagesSquare} label="Conversations" onClick={(e) => openMenu(e, [
            { label: 'New conversation', icon: Plus, action: () => setOpen(null) },
            ...(chat.conversations.length ? [{ separator: true as const }] : []),
            ...chat.conversations.map((x) => ({ label: x.title, checked: x.id === c?.id, action: () => setOpen(x.id) })),
          ])} />
          <b className="chat-title">{c?.title ?? 'New conversation'}</b>
        </>}
        end={c && <IconButton icon={Trash2} label="Delete conversation" onClick={remove} />} />}
      bodyClassName="chat-body">
      <Talk key={c?.id ?? ''} s={s} id={c?.id ?? null} onOpen={setOpen} />
    </SidebarLayout>
  );
}

function Talk({ s, id, onOpen }: { s: Session; id: string | null; onOpen: (id: string | null) => void }) {
  const c = chat.get(id);
  const items = id ? chat.read(id) : undefined;
  const [mine, setMine] = useState<string | null>(c?.works_in ?? null);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  // One it was allowed before, perhaps not this one.
  const other = mine && mine !== s.id ? manager.info(mine)?.name : undefined;
  const where: [string, string][] = [['', 'Its own session'], [s.id, 'This session, after asking'], ...(other ? [[mine!, `“${other}”, after asking`] as [string, string]] : [])];
  const at = c?.at && c.at !== s.id ? manager.info(c.at) : undefined;
  return (
    <>
      <Log items={items} id={id} loading={!!id && !items} />
      {c?.over ? (
        <div className="chat-over">
          <span className="k-weak">{chat.name || 'The program'} can’t continue this conversation, but you can still read it.</span>
          <Button variant="primary" icon={Plus} onClick={() => onOpen(null)}>New conversation</Button>
        </div>
      ) : (
        <div className="chat-foot">
          <div className="chat-state">
            <span role="status">{doing(c)}</span>
            {at && <Button size="sm" variant="plain" icon={Eye} title={`Open “${at.name}”, the session the assistant is using`} onClick={() => manager.attach(at.id)}>Watch</Button>}
          </div>
          <Compose ref={field} conversation={c} worksIn={mine} onAsked={onOpen} rows={2} label="Message" placeholder="Ask for something">
            <span className="chat-where"><span className="k-weak">Works in</span>
              <Select size="sm" label="Works in" value={mine && (mine === s.id || other) ? mine : ''} options={where} onChange={(v) => setMine(v || null)} /></span>
          </Compose>
        </div>
      )}
    </>
  );
}

/** What was said and done. It stays at the end while more comes, unless
 * someone scrolled up to read. */
function Log({ items, id, loading }: { items: ChatItem[] | undefined; id: string | null; loading: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const apps = useInstalledApps();
  const appName = useMemo(() => (app: string) => appLook({ label: app, names: [app] } as Parameters<typeof appLook>[0], apps).name, [apps]);
  const question = openQuestion(items)?.n;
  useLayoutEffect(() => { const el = ref.current; if (el && (follow.current || question !== undefined)) el.scrollTop = el.scrollHeight; }, [items, question]);
  // (The field below growing, or the window changing its size.)
  useEffect(() => {
    const el = ref.current!, seen = new ResizeObserver(() => { if (follow.current) el.scrollTop = el.scrollHeight; });
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const rows: ReactNode[] = [];
  for (let n = 0; items && n < items.length; n++) {
    const item = items[n];
    if (item.kind !== 'did') { rows.push(<Item key={n} id={id!} n={n} item={item} />); continue; }
    const from = n, steps = [item];
    for (let next = items[n + 1]; next?.kind === 'did'; next = items[n + 1]) { steps.push(next); n++; }
    rows.push(<Steps key={from} steps={steps} appName={appName} />);
  }
  return (
    <div ref={ref} className="chat-log" tabIndex={0} role="log" aria-label="Conversation"
      onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END; }}>
      {rows}
      {loading && <p className="k-weak">Loading…</p>}
      {!id && (
        <EmptyState icon={Bot} title="How can the assistant help?">
          {chat.name || 'The assistant'} can open and use apps, read your files and run commands on the server.
        </EmptyState>
      )}
    </div>
  );
}
