// Containers and rows: panels, sections, setting rows, lists, groups of
// rows, facts (Stats), empty states, toasts, places to drop things; and a window's layout: side
// navigation beside the content, toolbars.

import { Fragment, useId, useRef, useState, type HTMLAttributes, type ReactNode, type Ref } from 'react';
import { Button, cls, Icon, IconButton, type LucideIcon, type Tone } from './Button';
import { arrowNav } from './overlays';
import { ChevronDown, ChevronRight, CircleAlert, CircleCheck, TriangleAlert, X } from 'lucide-react';

/** A surface: bars' menus, cards, notices. */
export function Panel({ className, children, padded = true, ...rest }: HTMLAttributes<HTMLDivElement> & { padded?: boolean }) {
  return <div className={cls('k-panel', padded && 'k-padded', className)} {...rest}>{children}</div>;
}

/** A titled group of things (settings, controls). With an `id`, a link can
 * lead to it, and focus it (`revealSection`). */
export function Section({ title, description, actions, children, id }: { title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="k-section" id={id} tabIndex={id ? -1 : undefined}>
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

/** Goes to a Section inside `box`: scrolls it to the top and moves the focus
 * there, so that Tab goes on from it. */
export function revealSection(box: HTMLElement | null | undefined, id: string) {
  const el = box?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
  if (!box || !el) return;
  box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - parseFloat(getComputedStyle(box).paddingTop);
  el.focus({ preventScroll: true });
}

/** Things needed rarely, at the end of a group: a quiet row that says what
 * and how many they are, and shows them under it. */
export function Fold({ title, count, open, onToggle, children }: { title: string; count: number; open: boolean; onToggle: (open: boolean) => void; children: ReactNode }) {
  return (
    <div className="k-fold">
      <button type="button" className="k-fold-toggle" aria-expanded={open} onClick={() => onToggle(!open)}>
        <Icon icon={open ? ChevronDown : ChevronRight} size="sm" /><span>{title} ({count})</span>
      </button>
      {open && <div className="k-fold-body">{children}</div>}
    </div>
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
export function SettingRow({ id, label, description, children, badge, note, aside, disabledReason, highlight, target, stacked }: {
  id?: string;
  label: string;
  description?: string;
  children: ReactNode;
  badge?: ReactNode;
  /** Something about it here, now, under the description. */
  note?: ReactNode;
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
        {note}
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

/** A place to drop what's being dragged (in an app, so by pointer events:
 * the browser knows of no drag). Shown while there's something for it. */
export function DropTarget({ icon, title, detail, onDrop, className }: {
  icon: LucideIcon;
  title: string;
  /** What's dragged. */
  detail?: string;
  onDrop: () => void;
  className?: string;
}) {
  const [over, setOver] = useState(false);
  return (
    <div className={cls('k-panel k-drop-target', over && 'k-over', className)} role="status"
      onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)} onPointerUp={onDrop}>
      <Icon icon={icon} size="lg" />
      <span className="k-drop-target-text">
        <span className="k-drop-target-title">{title}</span>
        {detail && <span className="k-drop-target-detail">{detail}</span>}
      </span>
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

/** A state worth knowing, in place, among what it's about: its icon, a title
 * and words on what to do. It comes and goes with the state (a `Toast` is
 * for something that happened). */
export function Notice({ tone = 'warning', title, children, className }: { tone?: 'ok' | 'warning' | 'critical'; title: string; children?: ReactNode; className?: string }) {
  return (
    <div className={cls('k-notice', `k-notice-${tone}`, className)} role="status">
      <Icon icon={TOAST_ICON[tone]!} className="k-notice-icon" />
      <div className="k-notice-text"><b>{title}</b>{children && <small>{children}</small>}</div>
    </div>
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

// ------------------------------------------------------------ layout

/** One of a NavList's places. */
export interface NavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  /** After the label (a count, a Badge). */
  badge?: ReactNode;
  /** Tooltip (a folder's path). */
  title?: string;
  /** Some room above it: another kind of place begins. */
  gap?: boolean;
  /** Parts of it, listed under it while it's open. */
  links?: readonly { id: string; label: string }[];
}

/** The places down the side of a window (Settings' sections, the
 * monitor's pages, a file dialog's folders): one is open (`value`; none
 * when it's ""). The arrow keys move between them, Enter or Space opens.
 * The open one's `links` are under it; `onLink` goes to one.
 * `header` goes above them (a SearchField), `footer` at the bottom (the
 * host's name). On a narrow window, in a SidebarLayout, they become a
 * strip across the top that scrolls sideways (the footer hidden). */
export function NavList({ items, value, onChange, onLink, label, header, footer, className }: {
  items: readonly NavItem[];
  value: string;
  onChange: (id: string) => void;
  onLink?: (id: string) => void;
  label: string;
  header?: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <nav className={cls('k-nav', className)} aria-label={label}>
      {header && <div className="k-nav-header">{header}</div>}
      <div ref={ref} className="k-nav-items" onKeyDown={(e) => arrowNav(e, ref.current, e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')}>
        {items.map((x) => (
          <Fragment key={x.id}>
            <button type="button" data-menu-item className={cls('k-nav-item', value === x.id && 'k-on', x.gap && 'k-gap')} title={x.title}
              aria-current={value === x.id ? 'page' : undefined} onClick={() => onChange(x.id)}>
              <Icon icon={x.icon} /><span className="k-nav-label">{x.label}</span>{x.badge}
            </button>
            {value === x.id && !!x.links?.length && (
              <div className="k-nav-links" role="group" aria-label={x.label}>
                {x.links.map((l) => <button key={l.id} type="button" data-menu-item className="k-nav-link" onClick={() => onLink?.(l.id)}>{l.label}</button>)}
              </div>
            )}
          </Fragment>
        ))}
      </div>
      {footer && <div className="k-nav-footer">{footer}</div>}
    </nav>
  );
}

/** A window's layout: `sidebar` (a NavList) beside the content, with an
 * optional `toolbar` above the content and `footer` below it (a save bar).
 * The content scrolls (`bodyRef`, `bodyClassName` for the screen's own).
 * `divided`: a line between the sidebar and the content. On a narrow
 * window (600 px or less, measured on itself) the sidebar goes on top. */
export function SidebarLayout({ sidebar, toolbar, footer, children, className, bodyClassName, bodyRef, divided = true, ...rest }: {
  sidebar: ReactNode;
  toolbar?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  bodyRef?: Ref<HTMLDivElement>;
  divided?: boolean;
} & Omit<HTMLAttributes<HTMLDivElement>, 'children'>) {
  return (
    <div className={cls('k-sidebar-layout', !divided && 'k-plain', className)} {...rest}>
      <div className="k-sidebar-inner">
        {sidebar}
        <div className="k-sidebar-main">
          {toolbar}
          <div ref={bodyRef} className={cls('k-sidebar-body', bodyClassName)}>{children}</div>
          {footer}
        </div>
      </div>
    </div>
  );
}

/** A row of controls over content: `start` on the left, `end` on the
 * right; it wraps on a narrow window. `label` names it for screen
 * readers. */
export function Toolbar({ start, end, label, className }: { start?: ReactNode; end?: ReactNode; label?: string; className?: string }) {
  return (
    <div className={cls('k-toolbar', className)} role={label ? 'group' : undefined} aria-label={label}>
      {start && <div className="k-toolbar-start">{start}</div>}
      {end && <div className="k-toolbar-end">{end}</div>}
    </div>
  );
}

/** A heading over a run of rows: `media` (an app's icon) and `title`,
 * with `count` after it. With `onToggle` it folds: the heading is a button
 * with a chevron, and `open` says whether the rows show. `level`: the
 * heading's level (3 by default). */
export function ListGroup({ title, count, open = true, onToggle, media, level = 3, children, className }: {
  title: string;
  count?: number;
  open?: boolean;
  onToggle?: (open: boolean) => void;
  media?: ReactNode;
  level?: 2 | 3 | 4 | 5;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  const H = `h${level}` as 'h3';
  const text = <>{media && <span className="k-group-media">{media}</span>}<span className="k-group-title">{title}</span>{count !== undefined && <span className="k-group-count">{count}</span>}</>;
  const shown = !onToggle || open;
  return (
    <section className={cls('k-group', className)} aria-labelledby={id}>
      <H className="k-group-head" id={id}>
        {onToggle ? (
          <button type="button" className="k-group-toggle" aria-expanded={open} onClick={() => onToggle(!open)}>
            <Icon icon={open ? ChevronDown : ChevronRight} size="sm" className="k-group-chevron" />{text}
          </button>
        ) : text}
      </H>
      {shown && <div className="k-group-body">{children}</div>}
    </section>
  );
}
