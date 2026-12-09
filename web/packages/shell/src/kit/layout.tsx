// Containers and rows: panels, sections, setting rows, lists, toasts.

import { useRef, type HTMLAttributes, type ReactNode } from 'react';
import { cls, Icon, IconButton, type LucideIcon } from './Button';
import { arrowNav } from './overlays';
import { X } from 'lucide-react';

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
 * right. `badge` says where its value comes from; `highlight` marks a
 * search's words; `target` is shown briefly when a link leads here. */
export function SettingRow({ id, label, description, children, badge, highlight, target, stacked }: {
  id?: string;
  label: string;
  description?: string;
  children: ReactNode;
  badge?: ReactNode;
  highlight?: string;
  target?: boolean;
  /** The control under the text (wide ones: lists, text areas). */
  stacked?: boolean;
}) {
  return (
    <div className={cls('k-setting', stacked && 'k-stacked', target && 'k-target')} id={id} data-setting={id}>
      <div className="k-setting-text">
        <div className="k-setting-label"><Highlight text={label} query={highlight} />{badge}</div>
        {description && <div className="k-setting-desc"><Highlight text={description} query={highlight} /></div>}
      </div>
      <div className="k-setting-control">{children}</div>
    </div>
  );
}

/** Rows to pick from; arrow keys move between them. */
export function List({ children, label, className }: { children: ReactNode; label?: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  return <div ref={ref} className={cls('k-list', className)} role="list" aria-label={label} onKeyDown={(e) => arrowNav(e, ref.current)}>{children}</div>;
}

/** A row: an icon (or any picture), a title, a line under it, and things
 * at the end. Clickable when it has onClick. */
export function ListItem({ icon, media, title, subtitle, trailing, selected, onClick, onContextMenu, highlight, tooltip }: {
  icon?: LucideIcon;
  /** Instead of an icon: an app icon, an avatar… */
  media?: ReactNode;
  title: string;
  subtitle?: ReactNode;
  trailing?: ReactNode;
  selected?: boolean;
  onClick?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  highlight?: string;
  /** Tooltip. */
  tooltip?: string;
}) {
  const body = <>
    {(icon || media) && <span className="k-item-media">{icon ? <Icon icon={icon} /> : media}</span>}
    <span className="k-item-text">
      <span className="k-item-title"><Highlight text={title} query={highlight} /></span>
      {subtitle && <span className="k-item-sub">{typeof subtitle === 'string' ? <Highlight text={subtitle} query={highlight} /> : subtitle}</span>}
    </span>
  </>;
  return (
    <div className={cls('k-item', selected && 'k-on', onClick && 'k-clickable')} role="listitem" onContextMenu={onContextMenu}>
      {onClick
        ? <button type="button" data-menu-item className="k-item-main" title={tooltip} aria-current={selected || undefined} onClick={onClick}>{body}</button>
        : <div className="k-item-main" title={tooltip}>{body}</div>}
      {trailing && <span className="k-item-end">{trailing}</span>}
    </div>
  );
}

/** A short message in the corner; `onClose` adds a close button. */
export function Toast({ children, onClose, tone = 'neutral' }: { children: ReactNode; onClose?: () => void; tone?: 'neutral' | 'critical' }) {
  return (
    <div className={cls('k-toast', tone === 'critical' && 'k-critical')} role="status">
      <span className="k-toast-text">{children}</span>
      {onClose && <IconButton icon={X} label="Dismiss" size="sm" onClick={onClose} />}
    </div>
  );
}
