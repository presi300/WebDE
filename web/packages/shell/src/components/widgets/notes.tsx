// A note: text, or a list to tick off. Both are kept as text, a ticked line
// starting with "[x] ", so going from one to the other loses nothing.

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Swatches, Toggle } from '@webde/kit';
import type { WidgetProps } from './model';
import { Row } from './parts';

/** It's kept this long after the last key, and when it's left. */
const KEEP_AFTER_MS = 600;
const DONE = '[x] ';

const COLOURS = [{ color: '#f2c94c', name: 'Yellow' }, { color: '#4fd1a5', name: 'Green' }, { color: '#5ec4ff', name: 'Blue' }, { color: '#ff6b9a', name: 'Pink' }];

/** The text while it's written, and kept a moment later. */
function useDraft(value: string, keep: (v: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  const latest = useRef({ draft, keep });
  latest.current = { draft, keep };
  const flush = () => { const { draft: d, keep: k } = latest.current; if (d !== null) { k(d); latest.current.draft = null; setDraft(null); } };
  useEffect(() => {
    if (draft === null) return;
    const t = setTimeout(flush, KEEP_AFTER_MS);
    return () => clearTimeout(t);
  }, [draft]);
  useEffect(() => () => flush(), []);
  return [draft ?? value, setDraft, flush] as const;
}

export function Note({ props, set }: WidgetProps) {
  const [text, setText, flush] = useDraft(String(props.text ?? ''), (v) => set({ text: v }));
  return props.list
    ? <Checklist text={text} onChange={setText} onLeave={flush} />
    : <textarea className="w-note" value={text} placeholder="Write something…" aria-label="Note" spellCheck={false} onChange={(e) => setText(e.target.value)} onBlur={flush} />;
}

function Checklist({ text, onChange, onLeave }: { text: string; onChange: (v: string) => void; onLeave: () => void }) {
  const ref = useRef<HTMLUListElement>(null);
  const goTo = useRef<number | null>(null);
  const items = text.split('\n').map((l) => (l.startsWith(DONE) ? { done: true, text: l.slice(DONE.length) } : { done: false, text: l }));
  const put = (list: typeof items) => onChange(list.map((i) => (i.done ? DONE : '') + i.text).join('\n'));
  useEffect(() => {
    if (goTo.current === null) return;
    ref.current?.querySelectorAll('textarea')[goTo.current]?.focus();
    goTo.current = null;
  });
  const keys = (e: KeyboardEvent, i: number) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      goTo.current = i + 1;
      put(items.toSpliced(i + 1, 0, { done: false, text: '' }));
    } else if (e.key === 'Backspace' && !items[i].text && items.length > 1) {
      e.preventDefault();
      goTo.current = Math.max(0, i - 1);
      put(items.toSpliced(i, 1));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const all = ref.current?.querySelectorAll('textarea');
      all?.[i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
    }
  };
  return (
    <ul ref={ref} className="w-list" onBlur={onLeave}>
      {items.map((it, i) => (
        <li key={i} className={it.done ? 'w-ticked' : undefined}>
          <input type="checkbox" checked={it.done} aria-label={it.text || 'Item'} onChange={() => put(items.with(i, { ...it, done: !it.done }))} />
          <textarea rows={1} value={it.text} placeholder={items.length === 1 ? 'Add an item' : undefined} aria-label={`Item ${i + 1}`} spellCheck={false}
            onChange={(e) => put(items.with(i, { ...it, text: e.target.value }))} onKeyDown={(e) => keys(e, i)} />
        </li>
      ))}
    </ul>
  );
}

export function NoteSettings({ props, set }: WidgetProps) {
  return (
    <>
      <Row label="Checklist"><Toggle value={!!props.list} label="Checklist" onChange={(v) => set({ list: v })} /></Row>
      <Row label="Colour"><Swatches value={props.color} colors={COLOURS} label="Colour" onChange={(v) => set({ color: v })} /></Row>
    </>
  );
}
