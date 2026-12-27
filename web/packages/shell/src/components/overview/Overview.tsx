// The overview: every window of the session side by side, as large as fits
// (never larger than it is), over a dimmed desktop. Type to find one; the
// arrows and Enter, or a click, bring it forward; Escape or a click on the
// empty space closes it. Loaded the first time it opens.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type App, type Session, type Win } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Plus, X } from 'lucide-react';
import { cls, Icon, IconButton, SearchField, WindowCard } from '@webde/kit';
import { deskActions, deskName } from '../windows/Desks';
import { appName, loadApps } from '../bar/apps';
import { WindowIcon, WindowStill } from '../windows/thumb';
import { openMenu } from '../ui';
import { windowMenu } from '../windows/Windows';
import { overview } from './state';
import './overview.css';

/** Room around and between the cards, and what a card adds to its still
 * (its title above, its padding). */
const PAD = 32;
const GAP = 16;
const CARD_HEAD = 34;
const CARD_PAD = 16;

interface Placed { w: Win; width: number; height: number }

/** Rows of cards that fill `W`×`H` best: for each number of columns, each
 * window scaled to fit its cell (at most its own size); the most area
 * shown wins. */
export function arrange(wins: Win[], W: number, H: number): Placed[][] {
  const n = wins.length;
  if (!n || W <= 0 || H <= 0) return [];
  const size = (w: Win) => ({ w: Math.max(1, w.geo?.w || 800), h: Math.max(1, w.geo?.h || 600) });
  let best: Placed[][] = [], bestArea = -1;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cellW = (W - GAP * (cols - 1)) / cols - CARD_PAD;
    const cellH = (H - GAP * (rows - 1)) / rows - CARD_HEAD - CARD_PAD;
    if (cellW < 40 || cellH < 30) continue;
    const placed: Placed[][] = [];
    let area = 0;
    wins.forEach((w, i) => {
      const s = size(w), k = Math.min(1, cellW / s.w, cellH / s.h);
      const p = { w, width: Math.round(s.w * k), height: Math.round(s.h * k) };
      area += p.width * p.height;
      (placed[Math.floor(i / cols)] ??= []).push(p);
    });
    if (area > bestArea) { bestArea = area; best = placed; }
  }
  return best;
}

export default function Overview({ s }: { s: Session }) {
  useEmitter(s);
  const [q, setQ] = useState('');
  const [apps, setApps] = useState<App[]>([]);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [sel, setSel] = useState<number | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => { loadApps().then(setApps); }, []);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { search.current?.focus(); }, []);
  const refocus = () => search.current?.focus();
  // Escape closes it wherever the focus is (a dragged card's gone with its
  // window, say), and doesn't reach the app; the search's own Escape
  // clears it first.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.target === search.current) return;
      e.preventDefault();
      e.stopPropagation();
      overview.set(false);
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  const words = q.trim().toLowerCase();
  const wins = useMemo(() => s.deskWindows.filter((w) => !words || `${w.title} ${appName(w, apps)}`.toLowerCase().includes(words)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.version, words, apps]);
  const rows = arrange(wins, box.w - PAD * 2, box.h - PAD);
  const flat = rows.flat();
  // The window picked: the one asked for, else the one in front.
  const picked = flat.find((p) => p.w.id === sel)?.w ?? flat[0]?.w;

  const open = (w: Win) => {
    overview.set(false);
    if (w.minimized) s.minimize(w, false);
    s.focus(w.id);
  };
  const step = (by: 'left' | 'right' | 'up' | 'down') => {
    if (!picked) return;
    const r = rows.findIndex((row) => row.some((p) => p.w === picked));
    const c = rows[r].findIndex((p) => p.w === picked);
    let to: Win | undefined;
    if (by === 'left' || by === 'right') to = flat[(flat.findIndex((p) => p.w === picked) + (by === 'left' ? -1 : 1) + flat.length) % flat.length]?.w;
    else {
      const row = rows[r + (by === 'up' ? -1 : 1)];
      if (row) to = row[Math.min(c, row.length - 1)].w;
    }
    if (to) setSel(to.id);
  };

  return (
    <div className="overview" role="dialog" aria-label="All windows"
      // A press anywhere but on a window, a desktop or the search closes it.
      onPointerDown={(e) => { if (e.button === 0 && !(e.target as Element).closest('.k-wcard, .overview-search, .ov-desks')) overview.set(false); }}>
      <div className="overview-head">
        <SearchField ref={search} className="overview-search" value={q} placeholder="Type to find a window"
          aria-label="Find a window" onChange={(v) => { setQ(v); setSel(null); }}
          onEnter={() => { if (picked) open(picked); }}
          onEscape={() => overview.set(false)}
          onKeyDown={(e) => {
            const dir = ({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const)[e.key as 'ArrowLeft'];
            // Left and Right move the caret while there's text.
            if (dir && !(q && (dir === 'left' || dir === 'right'))) { e.preventDefault(); step(dir); }
          }} />
      </div>
      {!s.mobile && <DeskStrip s={s} dropped={refocus} />}
      <div ref={body} className="overview-body">
      {flat.length ? (
        <div className="overview-rows" role="listbox" aria-label="Windows">
          {rows.map((row, i) => (
            <div key={i} className="overview-row">
              {row.map(({ w, width, height }) => (
                <div key={w.id} className="overview-item" data-id={w.id} style={{ '--wcard-w': `${width + CARD_PAD}px`, '--ov-still-h': `${height}px` } as React.CSSProperties}
                  draggable onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, String(w.id)); e.dataTransfer.effectAllowed = 'move'; }}
                  // The keys go back to the search after a drag.
                  onDragEnd={refocus}
                  onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); s.close(w); } }}
                  onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}>
                  <WindowCard title={w.title} option active={w === picked} minimized={w.minimized} ownTab={w.inOwnTab}
                    icon={<WindowIcon w={w} size={16} />} still={<WindowStill w={w} width={width} refresh={500} />}
                    onOpen={() => open(w)} onClose={() => s.close(w)}
                    onContextMenu={(e) => openMenu(e, windowMenu(s, w))} />
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div className="overview-empty">{words ? `No window matches “${q.trim()}”.` : s.desks.count > 1 ? `No windows on ${deskName(s.desks.current)}.` : 'No windows open.'}</div>
      )}
      </div>
    </div>
  );
}

/** What a window card carries when it's dragged onto a desktop. */
const DRAG_TYPE = 'application/x-webde-window';
/** A desktop's picture: this wide. */
const DESK_W = 148;

/** The desktops, as small pictures of their windows: click one to show it,
 * drop a window on one to move it there, + for another. */
function DeskStrip({ s, dropped }: { s: Session; dropped: () => void }) {
  const [over, setOver] = useState<number | null>(null);
  const { count, current } = s.desks;
  const k = DESK_W / Math.max(1, s.width), h = Math.round(s.height * k);
  const drop = (i: number) => (e: React.DragEvent) => {
    e.preventDefault();
    setOver(null);
    const w = s.wins.get(Number(e.dataTransfer.getData(DRAG_TYPE)));
    if (w) s.moveToDesk(w, i);
    dropped();
  };
  // Taken on enter as well as over, so a quick drop lands too.
  const take = (i: number) => (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setOver(i);
  };
  const target = (i: number) => ({
    onDragEnter: take(i),
    onDragOver: take(i),
    onDragLeave: () => setOver((o) => (o === i ? null : o)),
    onDrop: drop(i),
  });
  return (
    <div className="ov-desks" role="group" aria-label="Desktops">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={cls('ov-desk', i === current && 'current', over === i && 'over')} {...target(i)}>
          <button type="button" className="ov-desk-pic" style={{ width: DESK_W, height: h }} aria-pressed={i === current}
            aria-label={deskName(i)} title={deskName(i)}
            onClick={() => s.switchDesk(i)} onContextMenu={(e) => openMenu(e, deskActions(s, i))}>
            {s.appWindows.filter((w) => (w.desk === i || w.desk === -1) && !w.minimized && !w.inOwnTab).sort((a, b) => a.z - b.z).map((w) => {
              const size = s.contentSize(w);
              return (
                <span key={w.id} className="ov-desk-win" style={{ left: w.x * k, top: w.y * k, width: Math.max(8, size.w * k), height: Math.max(6, (size.h + 32) * k) }}>
                  <WindowIcon w={w} size={14} />
                </span>
              );
            })}
          </button>
          <span className="ov-desk-name">{deskName(i)}</span>
          {count > 1 && (
            <IconButton className="ov-desk-remove" icon={X} size="sm" label={`Remove ${deskName(i)}`} onClick={() => s.removeDesk(i)} />
          )}
        </div>
      ))}
      <div className={cls('ov-desk', 'add', over === count && 'over')} {...target(count)}>
        <button type="button" className="ov-desk-pic" style={{ width: Math.round(h * 0.75), height: h }} aria-label="Add a desktop" title="Add a desktop (or drop a window here)"
          onClick={() => s.addDesk()}><Icon icon={Plus} /></button>
        <span className="ov-desk-name">&nbsp;</span>
      </div>
    </div>
  );
}
