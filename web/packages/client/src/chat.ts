// The chat: conversations with an agent program on the server
// (src/server/chat/). They're the server's, the same in every page; this
// keeps what's shown of them in step, over a WebSocket held while the chat
// is on in the settings.

import { api, LoginNeeded } from './api';
import { socket } from './socket';
import { Emitter } from './store';

/** Tried again after a lost connection: at first soon, then less often (ms). */
const RETRY_FIRST = 1000, RETRY_MAX = 15_000;

/** What the assistant wants to be allowed. */
export interface ChatQuestion {
  kind: 'ask';
  /** "webde": to use apps, all of WebDE's tools. Else what kind of thing it
   * is: "execute", "edit", "delete", "move", "read", "fetch", "other"… */
  what: string;
  /** The program's own words for it. */
  text: string;
  /** The command, the address or the files. */
  about?: string[];
  options: { id: string; name: string; kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' }[];
  /** The kind of option chosen, or "cancelled"; null: it waits. */
  answer: string | null;
}

export type ChatItem =
  | { kind: 'me'; text: string; at: number }
  /** The assistant's words, in Markdown. */
  | { kind: 'said'; text: string }
  /** Something it did; `app`: whose window that was in. */
  | { kind: 'did'; text: string; app?: string; state: 'now' | 'done' | 'failed' }
  | ChatQuestion
  /** WebDE's words about it; `bad`: something failed. */
  | { kind: 'note'; text: string; bad: boolean };

export interface Conversation {
  id: string;
  title: string;
  changed: number;
  /** It's answering, or was told to stop and hasn't yet. */
  busy: boolean;
  stopping: boolean;
  /** How many of its questions wait. */
  asks: number;
  /** The user's session it may ask to work in. */
  works_in: string | null;
  /** The session it worked in last. */
  at: string | null;
  /** It can only be read: the program can't go on with it. */
  over: boolean;
}

class Chat extends Emitter {
  /** The chat is on: there's a program to talk to. */
  on = false;
  connected = false;
  /** What the program is called. */
  name = '';
  /** The last one first. */
  conversations: Conversation[] = [];
  private items = new Map<string, ChatItem[]>();
  private shown = new Set<string>();
  private ws: WebSocket | null = null;
  private asked = new Map<number, { done: (id: string) => void; failed: (e: Error) => void }>();
  private next = 1;
  private failures = 0;
  private timer = 0;

  /** Whether it's on, as the server says (with the list of sessions). */
  follow(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    if (on) this.connect();
    else {
      clearTimeout(this.timer);
      this.drop();
      this.conversations = [];
      this.items.clear();
    }
    this.changed();
  }

  get(id: string | null | undefined) {
    return this.conversations.find((c) => c.id === id);
  }

  /** What's in a conversation, kept in step from now on. Undefined until
   * it's there. */
  read(id: string): ChatItem[] | undefined {
    if (!this.shown.has(id)) {
      this.shown.add(id);
      this.send({ t: 'open', id });
    }
    return this.items.get(id);
  }

  /** Ask something: in a conversation, or (null) a new one. `worksIn`: the
   * user's session it may ask to work in, instead of its own. The
   * conversation's id. */
  ask(text: string, id: string | null, worksIn: string | null): Promise<string> {
    return new Promise((done, failed) => {
      const ref = this.next++;
      if (!this.send({ t: 'ask', ref, id, text, works_in: worksIn })) { failed(new Error('there’s no connection to WebDE')); return; }
      this.asked.set(ref, { done, failed });
    });
  }

  /** Answer question `n` (its place in the conversation). */
  answer(id: string, n: number, option: string) { this.send({ t: 'answer', id, n, option }); }
  stop(id: string) { this.send({ t: 'stop', id }); }
  remove(id: string) { this.send({ t: 'remove', id }); }

  private send(m: object) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  private connect() {
    const ws = socket('/chat');
    this.ws = ws;
    ws.onopen = () => {
      this.failures = 0;
      this.connected = true;
      // (What changed while it was away isn't known: all of it again.)
      for (const id of this.shown) this.send({ t: 'open', id });
      this.changed();
    };
    ws.onmessage = (e) => this.heard(JSON.parse(e.data));
    ws.onclose = () => {
      this.drop();
      this.changed();
      // Logged out meanwhile? (The WebSocket doesn't say why it's refused.)
      if (++this.failures >= 2) api.me().then((me) => { if (me.state !== 'ok') location.reload(); }, (err) => { if (err instanceof LoginNeeded) location.reload(); });
      this.timer = window.setTimeout(() => this.connect(), Math.min(RETRY_MAX, RETRY_FIRST * 2 ** (this.failures - 1)));
    };
  }

  private drop() {
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    for (const a of this.asked.values()) a.failed(new Error('the connection was lost'));
    this.asked.clear();
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = null;
    ws.close();
  }

  private heard(m: any) {
    const items = this.items.get(m.id);
    switch (m.t) {
      case 'ping': this.send({ t: 'pong' }); return;
      case 'chat': {
        this.name = m.name || '';
        this.conversations = m.list;
        const there = new Set(this.conversations.map((c) => c.id));
        for (const id of [...this.shown]) if (!there.has(id)) { this.shown.delete(id); this.items.delete(id); }
        break;
      }
      case 'conversation': this.items.set(m.id, m.items); break;
      // (Of one that isn't read here: it comes whole when it is. Copies, so
      // that what's drawn from them knows they changed.)
      case 'item': if (items) this.items.set(m.id, items.toSpliced(m.n, 1, m.item)); break;
      case 'more': {
        const item = items?.[m.n];
        if (item?.kind === 'said') this.items.set(m.id, items!.with(m.n, { ...item, text: item.text + m.text }));
        break;
      }
      case 'asked': this.asked.get(m.ref)?.done(m.id); this.asked.delete(m.ref); break;
      case 'failed': this.asked.get(m.ref)?.failed(new Error(m.error)); this.asked.delete(m.ref); break;
      default: return;
    }
    this.changed();
  }
}
export const chat = new Chat();
