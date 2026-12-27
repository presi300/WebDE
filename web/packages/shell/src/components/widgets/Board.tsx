// Widgets where they're shown: on the desktop, and over a game. They go
// anywhere: dragged, or moved with the arrow keys. Pointing at one (or
// focusing it) shows its outline and its buttons.

import { Component, lazy, Suspense, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { GripVertical, LayoutDashboard, Pin, Settings as SettingsIcon, X } from 'lucide-react';
import { manager, reportError } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { anchorOf, cls, IconButton, Popover, Tabs, Toggle, type Anchor } from '@webde/kit';
import { useShell, type Widget } from '../../shell/config';
import { openMenu, type MenuItem } from '../ui';
import { drag } from './drag';
import { boards, changeWidget, removeWidget, type Place, type WidgetDef, type WidgetProps } from './model';
import { Row } from './parts';
import { SIZE_NAMES, sizeOf, WIDGETS } from './registry';
import { picker } from './state';
import './widgets.css';

const AddWidgets = lazy(() => import('./Add'));

/** The picker, once it's asked for. */
export function WidgetPicker() {
  useEmitter(picker);
  return picker.place && <Suspense fallback={null}><AddWidgets key={picker.place} place={picker.place} /></Suspense>;
}

/** An arrow key moves a widget this far, in px. */
const STEP = 8;
/** This close to the top, a widget's buttons go inside it. */
const TOOLS_REACH = 18;

/** One widget failing (a mistake in it, settings it can't read) isn't the
 * end of the desktop. */
class Guard extends Component<{ of: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: Error) { reportError('widget', e); }
  // Changed since: another try.
  componentDidUpdate(before: { of: string }) { if (this.state.failed && before.of !== this.props.of) this.setState({ failed: false }); }
  render() { return this.state.failed ? <p className="k-weak">This widget has stopped working. Check its settings, or remove it and add it again.</p> : this.props.children; }
}

/** A widget as it looks, wherever it's drawn. */
export function WidgetLook({ type, def, given }: { type: string; def: WidgetDef; given: Omit<WidgetProps, 's'> }) {
  useEmitter(manager);
  return (
    <div className={cls('widget', 'k-panel', `kind-${type}`, `size-${given.size}`)} style={given.props.color ? { '--note': given.props.color } as CSSProperties : undefined}>
      <Guard of={JSON.stringify([given.size, given.props])}><Suspense fallback={null}><def.View {...given} s={manager.active} /></Suspense></Guard>
    </div>
  );
}

/** `playing`: only the pinned ones, out of the pointer's way. */
export function WidgetBoard({ place, playing }: { place: Place; playing?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const widgets = useShell()[place].widgets;
  useLayoutEffect(() => {
    if (playing) return;
    boards.set(place, ref.current!);
    return () => { boards.delete(place); };
  }, [place, playing]);
  return (
    <div ref={ref} className={cls('widget-board', playing && 'playing')} inert={playing}>
      {widgets.filter((w) => !playing || w.pinned).map((w) => <Frame key={w.id} w={w} place={place} playing={playing} />)}
    </div>
  );
}

function Frame({ w, place, playing }: { w: Widget; place: Place; playing?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [settings, setSettings] = useState<Anchor | null>(null);
  const [inside, setInside] = useState(false);
  const def = WIDGETS[w.type];
  const name = def?.name ?? 'Unknown widget';
  const over = place === 'overlay';
  useLayoutEffect(() => { setInside((ref.current?.offsetTop ?? TOOLS_REACH) < TOOLS_REACH); }, [w.x, w.y, pos]);

  // Negative coordinates count from the right/bottom edge.
  const style: CSSProperties = pos ? { left: pos.x, top: pos.y } : {
    ...(w.x < 0 ? { right: -w.x } : { left: w.x }),
    ...(w.y < 0 ? { bottom: -w.y } : { top: w.y }),
  };
  const measure = () => {
    const el = ref.current!, board = el.parentElement!.getBoundingClientRect(), r = el.getBoundingClientRect();
    return { board, r, x: r.left - board.left, y: r.top - board.top };
  };
  const put = (x: number, y: number) => {
    const { board, r } = measure();
    x = Math.max(0, Math.min(board.width - r.width, x));
    y = Math.max(0, Math.min(board.height - r.height, y));
    // Near the right/bottom edge it's kept from there: the screen's size may
    // differ next time. (At the very edge -0 would read as the other one.)
    const right = board.width - (x + r.width), bottom = board.height - (y + r.height);
    changeWidget(place, w.id, (o) => ({ ...o, x: right < x ? -Math.max(1, Math.round(right)) : Math.round(x), y: bottom < y ? -Math.max(1, Math.round(bottom)) : Math.round(y) }));
  };
  const remove = () => removeWidget(place, w.id);
  const openSettings = () => setSettings(anchorOf(ref.current!));
  const given: Omit<WidgetProps, 's'> = {
    size: def ? sizeOf(w, def) : 'S', props: { ...def?.props, ...w.props }, over, openSettings,
    set: (change) => changeWidget(place, w.id, (o) => ({ ...o, props: { ...o.props, ...change } })),
  };
  const pin = () => changeWidget(place, w.id, (o) => ({ ...o, pinned: !o.pinned }));
  const configurable = !!def && (def.sizes.length > 1 || !!def.Settings || over);

  const keys = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget && !(e.target as Element).closest('.widget-grip')) return;
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (by) { e.preventDefault(); const at = measure(); put(at.x + by[0] * STEP, at.y + by[1] * STEP); }
    else if (e.key === 'Delete') { e.preventDefault(); remove(); }
  };
  const menu: MenuItem[] = [
    ...(configurable ? [{ label: 'Widget settings…', icon: SettingsIcon, action: openSettings }] : []),
    ...(over ? [{ label: 'Keep on screen while playing', icon: Pin, checked: !!w.pinned, action: pin }] : []),
    ...(def && def.sizes.length > 1 ? [{ separator: true } as MenuItem, ...def.sizes.map((size) => ({ label: SIZE_NAMES[size], checked: size === given.size, action: () => changeWidget(place, w.id, (o) => ({ ...o, size })) }))] : []),
    { separator: true },
    { label: 'Remove widget', icon: X, danger: true, action: remove },
  ];
  return (
    <div ref={ref} className={cls('widget-frame', `frame-${w.type}`, pos && 'moving', settings && 'chosen', inside && 'tools-inside')} style={style}
      tabIndex={playing ? -1 : 0} role="group" aria-label={name} data-widget={w.id} onKeyDown={keys}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target as Element).closest('textarea, input, select')) return;
        // (React's events come from its popover too, which isn't in it.)
        if (!ref.current!.contains(e.target as Node)) return;
        const at = measure();
        if (!over) manager.active?.focus(null);
        let to: { x: number; y: number } | null = null;
        drag(e, (dx, dy) => { to = { x: Math.max(0, at.x + dx), y: Math.max(0, at.y + dy) }; setPos(to); }, () => {
          if (to) put(to.x, to.y);
          setPos(null);
        });
      }}
      onContextMenu={(e) => { if (ref.current!.contains(e.target as Node)) openMenu(e, menu); }}>
      {def
        ? <WidgetLook type={w.type} def={def} given={given} />
        : <div className="widget k-panel size-S"><LayoutDashboard size={20} className="k-weak" /><small className="k-weak">This version of WebDE has no widget “{w.type}”.</small></div>}
      {!playing && (
        <div className="widget-tools k-panel">
          <IconButton size="sm" icon={GripVertical} label={`Move ${name} (arrow keys)`} className="widget-grip" />
          {configurable && <IconButton size="sm" icon={SettingsIcon} label={`${name} settings`} active={!!settings} onClick={() => (settings ? setSettings(null) : openSettings())} />}
          <IconButton size="sm" icon={X} label={`Remove ${name}`} onClick={remove} />
        </div>
      )}
      {settings && def && (
        <Popover anchor={settings} onClose={() => setSettings(null)} className="widget-settings" label={`${name} settings`}>
          <div className="widget-settings-head"><b>{name}</b><IconButton size="sm" icon={X} label="Close" onClick={() => setSettings(null)} /></div>
          {def.Settings && <def.Settings {...given} s={manager.active} />}
          {def.sizes.length > 1 && (
            <Row label="Size"><Tabs size="sm" value={given.size} label="Size" options={[...def.sizes].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)).map((v) => ({ value: v, label: SIZE_NAMES[v] }))}
              onChange={(size) => changeWidget(place, w.id, (o) => ({ ...o, size }))} /></Row>
          )}
          {over && <Row label="Keep on screen while playing" hint="Clicks go through to the game."><Toggle value={!!w.pinned} label="Keep on screen while playing" onChange={pin} /></Row>}
        </Popover>
      )}
    </div>
  );
}

const ORDER = ['XS', 'S', 'M', 'L'];
