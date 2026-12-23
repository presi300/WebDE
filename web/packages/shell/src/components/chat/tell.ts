// Says so when the assistant has a question or an answer in a conversation
// that isn't on screen.

import { chat, manager, toasts, type Conversation } from '@webde/client';
import { openChat } from '../WebApps';

/** How long an answer and a question are announced (ms): a question holds
 * it up, so that's there for longer. */
const ANSWER_MS = 6000, QUESTION_MS = 20_000;

/** Whether what's new in a conversation is seen anyway: the chat's window is
 * there, or nothing covers the large widget, which shows the latest one. */
function inView(c: Conversation) {
  const s = manager.active;
  if (!s || document.visibilityState !== 'visible') return false;
  const there = [...s.wins.values()].filter((w) => (w.kind === 'toplevel' || w.kind === 'web') && !w.minimized && s.onDesk(w));
  return there.some((w) => w.web?.app === 'chat')
    || (!there.length && c.id === chat.conversations[0]?.id && !!document.querySelector('.widget.kind-assistant.size-L'));
}

export function tellOfAnswers() {
  let before = new Map<string, Conversation>();
  /** What's announced now, by conversation. */
  const told = new Map<string, number>();
  const take = (id: string) => { toasts.dismiss(told.get(id) ?? 0); told.delete(id); };
  const look = () => {
    const now = new Map(chat.conversations.map((c) => [c.id, c]));
    const was = before;
    before = now;
    for (const id of [...told.keys()]) {
      const c = now.get(id);
      // Seen by now, or gone on with (also on another device).
      if (!c || inView(c) || (was.get(id)?.asks ?? 0) > c.asks || (c.busy && !c.asks)) take(id);
    }
    for (const c of now.values()) {
      const old = was.get(c.id);
      if (!old || inView(c)) continue;
      const open = { label: 'Open', run: () => openChat(c.id) };
      const say = (text: string, ms: number, tone: 'warning' | 'neutral') => { take(c.id); told.set(c.id, toasts.show(`${text}: ${c.title}`, ms, tone, open)); };
      if (c.asks > old.asks) say('The assistant has a question', QUESTION_MS, 'warning');
      else if (old.busy && !c.busy) say('The assistant is done', ANSWER_MS, 'neutral');
    }
  };
  chat.subscribe(look);
  // (Its window opened, by whatever way.)
  manager.subscribe(look);
}
