// Containers and rows: panels, sections, setting rows, lists, facts
// (Stats), empty states, toasts.

import { useRef, type HTMLAttributes, type ReactNode } from 'react';
import { Button, cls, Icon, IconButton, type LucideIcon, type Tone } from './Button';
import { arrowNav } from './overlays';
import { CircleAlert, CircleCheck, TriangleAlert, X } from 'lucide-react';

/** A surface: bars' menus, cards, notices. */
export function Panel({ className, children, padded = true, ...rest }: HTMLAttributes<HTMLDivElement> & { padded?: boolean }) {
  return <div className={cls('k-panel', padded && 'k-padded', className)} {...rest}>{children}</div>;
}

/** A titled group of things (settings, controls). */
export function Section({ title, description, actions, children, id }: { title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="k-section" id={id}>
      <header className="k-section-head">
        <div>
          <h3>{title}</h3>
          {description && <p className="k-weak">{description}</p>}
        </div>
        {actions && <div className="k-section-actions">{actions}</div>}
      </header>
      <div className="k-section-body">{children}</div>
    </section>
  );
}

/** `text` with the parts that match `query` (each word of it, any case)
 * marked, for search results. */
export function Highlight({ text, query }: { text: string; query?: string }) {
  const words = (query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return <>{text}</>;
  const lower = text.toLowerCase();
  const marks = new Array<boolean>(text.length).fill(false);
  for (const w of words) {
    for (let i = lower.indexOf(w); i >= 0; i = lower.indexOf(w, i + 1)) marks.fill(true, i, i + w.length);
  }
  const out: ReactNode[] = [];
  let start = 0;
  for (let i = 1; i <= text.length; i++) {
    if (i === text.length || marks[i] !== marks[start]) {
      const part = text.slice(start, i);
      out.push(marks[start] ? <mark key={start}>{part}</mark> : part);
      start = i;
    }
  }
  return <>{out}</>;
}

/** One setting: its name and description on the left, its control on the
 * right (or under them, `stacked`: pickers, lists). `badge` says where its
 * value comes from; `aside` sits at the end of the label (a link, a
 * legend); `disabledReason` says why it can't be changed, so a setting is
 * never just greyed out; `highlight` marks a search's words; `target` is
 * shown briefly when a link leads here. */
export function SettingRow({ id, label, description, children, badge, aside, disabledReason, highlight, target, stacked }: {
  id?: string;
  label: string;
  description?: string;
  children: ReactNode;
  badge?: ReactNode;
  aside?: ReactNode;
  disabledReason?: string;
  highlight?: string;
  target?: boolean;
  stacked?: boolean;
}) {
  return (
    <div className={cls('k-setting', stacked && 'k-stacked', target && 'k-target', disabledReason && 'k-disabled')} id={id} data-setting={id}>
      <div className="k-setting-text">
        <div className="k-setting-label"><span><Highlight text={label} query={highlight} />{badge}</span>{aside && <span className="k-setting-aside">{aside}</span>}</div>
        {description && <div className="k-setting-desc"><Highlight text={description} query={highlight} /></div>}
        {disabledReason && <div className="k-setting-reason">{disabledReason}</div>}
      </div>
      <div className="k-setting-control">{children}</div>
    </div>
  );
}

/** Scrolls `box` so `el` (inside it) shows: `nearest` scrolls only as far
 * as needed, `center` puts it in the middle. Only `box` moves, unlike
 * `scrollIntoView`, which also scrolls everything around it (the desktop
 * under a window). */
export function scrollToShow(box: HTMLElement | null | undefined, el: Element | null | undefined, block: 'nearest' | 'center' = 'nearest') {
  if (!box || !el) return;
  const b = box.getBoundingClientRect(), r = el.getBoundingClientRect();
  if (block === 'center') box.scrollTop += r.top - b.top - (box.clientHeight - r.height) / 2;
  else if (r.top < b.top) box.scrollTop += r.top - b.top;
  else if (r.bottom > b.bottom) box.scrollTop += Math.min(r.bottom - b.bottom, r.top - b.top);
}

/** Rows to pick from; arrow keys move between them. */
export function List({ children, label, className }: { children: ReactNode; label?: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  return <div ref={ref} className={cls('k-list', className)} role="list" aria-label={label} onKeyDown={(e) => arrowNav(e, ref.current)}>{children}</div>;
}

/** A row: an icon (or any picture), a title, a line under it, and things
 * at the end. Clickable when it has onClick. `subtitle` is a short fact
 * (weak, one line); `description` a sentence about it (it may wrap). */
export function ListItem({ icon, media, title, subtitle, description, badge, trailing, selected, disabled, onClick, onContextMenu, highlight, tooltip }: {
  icon?: LucideIcon;
  /** Instead of an icon: an app icon, an avatar… */
  media?: ReactNode;
  title: string;
  subtitle?: ReactNode;
  description?: string;
  /** After the title (a Badge). */
  badge?: ReactNode;
  trailing?: ReactNode;
  selected?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  highlight?: string;
  /** Tooltip. */
  tooltip?: string;
}) {
  const body = <>
    {(icon || media) && <span className="k-item-media">{icon ? <Icon icon={icon} /> : media}</span>}
    <span className="k-item-text">
      <span className="k-item-title"><Highlight text={title} query={highlight} />{badge}</span>
      {subtitle && <span className="k-item-sub">{typeof subtitle === 'string' ? <Highlight text={subtitle} query={highlight} /> : subtitle}</span>}
      {description && <span className="k-item-desc"><Highlight text={description} query={highlight} /></span>}
    </span>
  </>;
  return (
    <div className={cls('k-item', selected && 'k-on', onClick && !disabled && 'k-clickable', disabled && 'k-disabled')} role="listitem" onContextMenu={onContextMenu}>
      {onClick
        ? <button type="button" data-menu-item className="k-item-main" title={tooltip} aria-current={selected || undefined} disabled={disabled} onClick={onClick}>{body}</button>
        : <div className="k-item-main" title={tooltip}>{body}</div>}
      {trailing && <span className="k-item-end">{trailing}</span>}
    </div>
  );
}

/** A short message: `tone` for how it went, an `action` to do something
 * about it, `onClose` for a close button. */
const TOAST_ICON: Record<string, LucideIcon | undefined> = { ok: CircleCheck, warning: TriangleAlert, critical: CircleAlert };

export function Toast({ children, onClose, tone = 'neutral', icon, action }: {
  children: ReactNode;
  onClose?: () => void;
  tone?: 'neutral' | 'ok' | 'warning' | 'critical';
  icon?: LucideIcon;
  action?: { label: string; onClick: () => void };
}) {
  // A tone always comes with its icon: never colour alone.
  const shown = icon || TOAST_ICON[tone];
  return (
    <div className={cls('k-toast', tone !== 'neutral' && `k-${tone}`)} role={tone === 'critical' ? 'alert' : 'status'}>
      {shown && <Icon icon={shown} className="k-toast-icon" />}
      <span className="k-toast-text">{children}</span>
      {action && <Button size="sm" onClick={action.onClick}>{action.label}</Button>}
      {onClose && <IconButton icon={X} label="Dismiss" size="sm" onClick={onClose} />}
    </div>
  );
}

/** Facts as names and values, aligned, numbers that don't jitter. `well`:
 * on a sunken background, in rows (the status menu); `plain`: a grid of
 * names over values (the monitor's details), as many to a row as fit
 * unless `columns` says. */
export function Stats({ items, columns, look = 'well', className }: {
  items: readonly { label: string; value: ReactNode; title?: string }[];
  columns?: 1 | 2 | 3 | 4;
  look?: 'well' | 'plain';
  className?: string;
}) {
  return (
    <dl className={cls('k-stats', `k-stats-${look}`, className)} style={columns ? { '--k-cols': columns } as React.CSSProperties : undefined}>
      {items.map((x) => <div key={x.label} className="k-stat" title={x.title}><dt>{x.label}</dt><dd>{x.value}</dd></div>)}
    </dl>
  );
}

/** In place of a list with nothing in it: what's missing, and what to do
 * next (`action`: the button that does it). */
export function EmptyState({ icon, title, children, action, tone }: { icon?: LucideIcon; title: string; children?: ReactNode; action?: ReactNode; tone?: Tone }) {
  return (
    <div className={cls('k-empty', tone && `k-empty-${tone}`)}>
      {icon && <Icon icon={icon} size="lg" className="k-empty-icon" />}
      <div className="k-empty-title">{title}</div>
      {children && <div className="k-empty-text">{children}</div>}
      {action && <div className="k-empty-action">{action}</div>}
    </div>
  );
}
