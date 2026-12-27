// The screenshot editor: crop the picture, draw on it, hide parts of it,
// then copy, save or download it. The picture itself is never changed: the
// marks are drawn over it (marks.ts, draw.ts), so every step can be undone.
// Loaded with the first screenshot.

import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { Crop, Download, EyeOff, Highlighter, MousePointer2, MoveUpRight, Pencil, Redo2, Square, Type, Undo2 } from 'lucide-react';
import { api, toasts, type Session, type Win } from '@webde/client';
import { AreaSelect, Button, IconButton, Slider, Swatches, type Area, type LucideIcon } from '@webde/kit';
import { inkOn, measureText, png, render } from './draw';
import { bounds, boxOf, changed, cropTo, markAt, moved, redone, textSize, undone, type Doc, type History, type Mark, type MarkType, type Point } from './marks';
import { screenshot, type Shot } from './state';
import './screenshot.css';

type Tool = 'select' | 'crop' | MarkType;
const TOOLS: { id: Tool; label: string; icon: LucideIcon }[] = [
  { id: 'select', label: 'Select and move', icon: MousePointer2 },
  { id: 'crop', label: 'Crop', icon: Crop },
  { id: 'draw', label: 'Draw', icon: Pencil },
  { id: 'highlight', label: 'Highlight', icon: Highlighter },
  { id: 'arrow', label: 'Arrow', icon: MoveUpRight },
  { id: 'box', label: 'Box', icon: Square },
  { id: 'text', label: 'Text', icon: Type },
  { id: 'hide', label: 'Hide', icon: EyeOff },
];

/** Colours that stand out from most pictures and from each other. They're
 * the picture's, not the theme's, so they're the same in both modes. */
const COLORS = [
  { color: '#ff5c5c', name: 'Red' }, { color: '#ffb547', name: 'Orange' }, { color: '#3ccf8e', name: 'Green' },
  { color: '#8ca0ff', name: 'Blue' }, { color: '#ffffff', name: 'White' }, { color: '#000000', name: 'Black' },
];

/** Line thickness (CSS px of the page the picture is of). */
const THICKNESS = { min: 1, max: 12, usual: 4 };
/** Room around the picture (px). */
const MARGIN = 16;
/** A press this close to a mark (px on the screen) picks it. */
const SLACK = 5;
/** A drag shorter than this (px on the screen) makes no mark. */
const MIN_DRAG = 3;
/** An arrow key moves a mark this far (px of the page; with Shift, more). */
const NUDGE = 1;
const NUDGE_MORE = 10;

let nextId = 1;

const pad = (n: number) => String(n).padStart(2, '0');
/** A name that sorts by time, without characters some systems refuse. */
const fileName = (d: Date) => `Screenshot ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}.png`;

export default function Editor({ s, w }: { s: Session; w: Win }) {
  const { image, scale, taken } = w.web!.props!.shot as Shot;
  const [h, edit] = useReducer((now: History, next: (h: History) => History) => next(now), null,
    (): History => ({ past: [], now: { marks: [], crop: { x: 0, y: 0, w: image.width, h: image.height } }, future: [] }));
  const doc = h.now;
  const [tool, setToolNow] = useState<Tool>('arrow');
  const [color, setColor] = useState(COLORS[0].color);
  const [thickness, setThickness] = useState(THICKNESS.usual);
  const [sel, setSel] = useState<number | null>(null);
  /** The mark being drawn or dragged, not a step yet. */
  const [draft, setDraft] = useState<Mark | null>(null);
  /** Text being typed: a new one, or a mark's. */
  const [typing, setTyping] = useState<{ at: Point; text: string; id?: number } | null>(null);
  const [keep, setKeep] = useState<Area | null>(null);
  /** The steps it was last copied, saved or downloaded at. */
  const [kept, setKept] = useState<Doc | null>(null);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const well = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const el = well.current!;
    const measure = () => setRoom({ w: el.clientWidth - 2 * MARGIN, h: el.clientHeight - 2 * MARGIN });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { root.current?.focus({ preventScroll: true }); }, []);

  /** Screen px per pixel of the picture: its own size, or what fits. */
  const k = Math.max(0.01, Math.min(1 / scale, room.w / doc.crop.w, room.h / doc.crop.h));
  const measure = (m: Mark & { type: 'text' }) => measureText(m, scale);

  const shown = draft ? (doc.marks.some((m) => m.id === draft.id) ? doc.marks.map((m) => (m.id === draft.id ? draft : m)) : [...doc.marks, draft]) : doc.marks;
  useLayoutEffect(() => {
    // (The text being typed is in a field, not on the picture.)
    render(canvas.current!, image, scale, { crop: doc.crop, marks: typing?.id ? shown.filter((m) => m.id !== typing.id) : shown });
  });

  const selected = tool === 'select' ? shown.find((m) => m.id === sel) : undefined;
  const put = (marks: Mark[], as?: string) => edit((x) => changed(x, { ...x.now, marks }, as));
  const replace = (m: Mark, as?: string) => put(doc.marks.map((x) => (x.id === m.id ? m : x)), as);
  const remove = (id: number) => { put(doc.marks.filter((m) => m.id !== id)); setSel(null); };

  const setTool = (t: Tool) => {
    setToolNow(t);
    setKeep(null);
    if (t !== 'select') setSel(null);
  };
  const pick = (m: Mark) => {
    setSel(m.id);
    setColor(m.color);
    setThickness(Math.round(m.size / scale));
  };
  const recolor = (c: string) => { setColor(c); if (selected) replace({ ...selected, color: c }); };
  const resize = (t: number) => { setThickness(t); if (selected) replace({ ...selected, size: t * scale }, `size ${selected.id}`); };
  const step = (by: (h: History) => History) => { setDraft(null); setTyping(null); setKeep(null); edit(by); };
  const crop = () => {
    if (!keep) return;
    const c = doc.crop;
    edit((x) => changed(x, { ...x.now, crop: cropTo(c, { x: c.x + keep.x / k, y: c.y + keep.y / k, w: keep.w / k, h: keep.h / k }) }));
    setTool('select');
  };

  const type = (text: string) => {
    if (!typing) return;
    setTyping(null);
    const t = text.trim(), was = doc.marks.find((m) => m.id === typing.id);
    if (was?.type === 'text') { if (!t) remove(was.id); else if (t !== was.text) replace({ ...was, text: t }); }
    else if (t) put([...doc.marks, { id: nextId++, type: 'text', color, size: thickness * scale, at: typing.at, text: t }]);
    root.current?.focus({ preventScroll: true });
  };

  const press = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !e.isPrimary || tool === 'crop') return;
    e.preventDefault(); // the focus stays (a field being typed in ends by itself)
    const box = canvas.current!.getBoundingClientRect();
    const at = (ev: { clientX: number; clientY: number }): Point => ({ x: doc.crop.x + (ev.clientX - box.left) / k, y: doc.crop.y + (ev.clientY - box.top) / k });
    const from = at(e);
    if (typing) return; // (its field's blur keeps it)
    root.current?.focus({ preventScroll: true });
    const hit = tool === 'select' || tool === 'text' ? markAt(doc.marks, from, SLACK / k, measure) : undefined;
    if (tool === 'text') {
      if (hit?.type === 'text') { pick(hit); setTyping({ at: hit.at, text: hit.text, id: hit.id }); } else setTyping({ at: from, text: '' });
      return;
    }
    if (tool === 'select') {
      if (!hit) { setSel(null); return; }
      pick(hit);
      if (hit.type === 'text' && e.detail === 2) { setTyping({ at: hit.at, text: hit.text, id: hit.id }); return; }
    }
    const size = thickness * scale, id = nextId++;
    let mark: Mark | null = null;
    const points = [from];
    const during = (to: Point): Mark => {
      switch (tool) {
        case 'select': return moved(hit!, to.x - from.x, to.y - from.y);
        case 'arrow': return { id, type: 'arrow', color, size, from, to };
        case 'draw': case 'highlight': return { id, type: tool, color, size, points: [...points] };
        default: return { id, type: tool as 'box' | 'hide', color, size, box: boxOf(from, to) };
      }
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      for (const p of ev.getCoalescedEvents?.() ?? [ev]) points.push(at(p));
      const to = at(ev);
      if (!mark && Math.hypot(to.x - from.x, to.y - from.y) * k < MIN_DRAG) return;
      setDraft(mark = during(to));
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDraft(null);
      const done = mark;
      if (!done || ev.type === 'pointercancel') return;
      if (hit) replace(done); else put([...doc.marks, done]);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  // -- what becomes of it

  const copy = () => { setKept(doc); s.copyImage(png(image, scale, doc)).catch(report); };
  const save = async () => {
    setBusy(true);
    try {
      const { path } = await api.saveScreenshot(await png(image, scale, doc), fileName(taken));
      setKept(doc);
      toasts.show(`Saved as ${path}`, 4000);
    } catch (e) { report(e); } finally { setBusy(false); }
  };
  const download = async () => {
    try {
      const url = URL.createObjectURL(await png(image, scale, doc));
      Object.assign(document.createElement('a'), { href: url, download: fileName(taken) }).click();
      // (Once the browser has started on it.)
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setKept(doc);
    } catch (e) { report(e); }
  };
  /** Another one: this window goes, or only out of the way if it has work in
   * it that isn't kept anywhere. */
  const again = () => {
    if (kept === doc || !doc.marks.length) s.close(w); else s.minimize(w, true);
    screenshot.start();
  };

  const key = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.tagName === 'INPUT' && (t as HTMLInputElement).type === 'text') return;
    const ctrl = e.ctrlKey || e.metaKey, code = e.key.toLowerCase();
    const dir = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (ctrl && code === 'z') step(e.shiftKey ? redone : undone);
    else if (ctrl && code === 'y') step(redone);
    else if (ctrl && code === 'c') copy();
    else if (ctrl && code === 's') save();
    else if (e.key === 'Enter' && keep && !t.closest('button')) crop();
    else if (e.key === 'Escape' && (keep || tool === 'crop')) { if (keep) setKeep(null); else setTool('select'); }
    else if (e.key === 'Escape' && selected) setSel(null);
    else if (selected && (e.key === 'Delete' || e.key === 'Backspace')) remove(selected.id);
    else if (selected && dir && !t.closest('[role=radiogroup], input')) {
      const by = (e.shiftKey ? NUDGE_MORE : NUDGE) * scale;
      replace(moved(selected, dir[0] * by, dir[1] * by), `move ${selected.id}`);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const place = (p: Point) => ({ left: (p.x - doc.crop.x) * k, top: (p.y - doc.crop.y) * k });
  const around = selected && !typing ? bounds(selected, measure) : null;
  const size = keep ? cropTo(doc.crop, { x: doc.crop.x + keep.x / k, y: doc.crop.y + keep.y / k, w: keep.w / k, h: keep.h / k }) : doc.crop;
  return (
    <div ref={root} className="shot-editor" tabIndex={-1} onKeyDown={key}>
      <div className="shot-tools" role="group" aria-label="Tools">
        {TOOLS.map((t) => <IconButton key={t.id} icon={t.icon} label={t.label} active={tool === t.id} onClick={() => setTool(t.id)} />)}
      </div>
      {tool === 'crop' ? (
        <div className="shot-style">
          <span className="k-weak">Drag to select the area to keep.</span>
          <Button variant="primary" size="sm" disabled={!keep} onClick={crop}>Crop</Button>
        </div>
      ) : (
        <div className="shot-style">
          <Swatches label="Colour" value={color} colors={COLORS} onChange={recolor} />
          <span className="shot-thickness"><span className="k-weak" aria-hidden>Thickness</span><Slider label="Thickness" value={thickness} min={THICKNESS.min} max={THICKNESS.max} onChange={resize} /></span>
        </div>
      )}
      <div className="shot-steps">
        <IconButton icon={Undo2} label="Undo" disabled={!h.past.length} onClick={() => step(undone)} />
        <IconButton icon={Redo2} label="Redo" disabled={!h.future.length} onClick={() => step(redone)} />
        <IconButton className="shot-phone" icon={Download} label="Download" onClick={download} />
      </div>
      <div ref={well} className="shot-well">
        <div className={`shot-picture tool-${tool}`} style={{ width: doc.crop.w * k, height: doc.crop.h * k }} onPointerDown={press}>
          <canvas ref={canvas} role="img" aria-label="Screenshot" />
          {around && <div className="shot-selected" style={{ ...place(around), width: around.w * k, height: around.h * k }} />}
          {tool === 'crop' && <AreaSelect value={keep} onChange={setKeep} label="Part to keep" />}
          {typing && <TextBox key={typing.id ?? 'new'} start={typing.text} style={{ ...place(typing.at), fontSize: textSize(thickness * scale, scale) * k, background: color, color: inkOn(color) }} onDone={type} onCancel={() => { setTyping(null); root.current?.focus({ preventScroll: true }); }} />}
        </div>
      </div>
      <div className="shot-foot">
        <span className="shot-size k-weak">{size.w} × {size.h} pixels</span>
        <Button variant="plain" className="shot-desktop" onClick={again}>New screenshot</Button>
        <Button variant="plain" className="shot-desktop" onClick={download}>Download</Button>
        <Button onClick={copy}>Copy</Button>
        <Button variant="primary" disabled={busy} onClick={save}>Save to Pictures</Button>
      </div>
    </div>
  );
}

const report = (e: unknown) => toasts.show(`Couldn’t save the screenshot: ${e instanceof Error ? e.message : e}`, 6000, 'critical');

/** Where a text is typed: on the picture, looking as it will. Enter or a
 * press elsewhere keeps it, Escape doesn't. */
function TextBox({ start, style, onDone, onCancel }: { start: string; style: React.CSSProperties; onDone: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(start);
  const ref = useRef<HTMLInputElement>(null);
  const over = useRef(false);
  useEffect(() => { ref.current!.focus({ preventScroll: true }); ref.current!.select(); }, []);
  const end = (how: () => void) => { if (over.current) return; over.current = true; how(); };
  return (
    <span className="shot-text" style={style} data-value={text || ' '} onPointerDown={(e) => e.stopPropagation()}>
      <input ref={ref} type="text" size={1} aria-label="Text" value={text} spellCheck={false} onChange={(e) => setText(e.target.value)}
        onBlur={() => end(() => onDone(text))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') end(() => onDone(text));
          else if (e.key === 'Escape') end(onCancel);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }} />
    </span>
  );
}
