// Icons, buttons, and small pieces: badges, chips, keys, status dots.

import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Check, type LucideIcon } from 'lucide-react';

export type { LucideIcon };

/** (As the client library's: neither needs the other for this.) */
const isMac = /mac/i.test((navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || '')
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints === 0);

/** Joins class names, skipping empty ones. */
export const cls = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');

const ICON_PX = { sm: 14, md: 16, lg: 20 } as const;
export type IconSize = keyof typeof ICON_PX | number;

/** A Lucide icon at one of the kit's sizes, in the text's colour. */
export function Icon({ icon: I, size = 'md', className }: { icon: LucideIcon; size?: IconSize; className?: string }) {
  const px = typeof size === 'number' ? size : ICON_PX[size];
  return <I size={px} strokeWidth={2} absoluteStrokeWidth className={cls('k-icon', className)} aria-hidden />;
}

/** primary: the main action (filled with the accent); secondary: an
 * outlined button; plain: no frame (toolbars, lists); danger: destroys
 * something. */
export type ButtonVariant = 'primary' | 'secondary' | 'plain' | 'danger';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  icon?: LucideIcon;
  /** Shown pressed (a button that toggles something on). */
  active?: boolean;
  ref?: React.Ref<HTMLButtonElement>;
}

export function Button({ variant = 'secondary', size = 'md', icon, active, className, children, type = 'button', ...rest }: ButtonProps) {
  return (
    <button type={type} className={cls('k-btn', `k-btn-${variant}`, size === 'sm' && 'k-sm', !children && 'k-btn-icon', active && 'k-active', className)}
      aria-pressed={active} {...rest}>
      {icon && <Icon icon={icon} size={size === 'sm' ? 'sm' : 'md'} />}
      {children !== undefined && children !== null && <span className="k-btn-label">{children}</span>}
    </button>
  );
}

/** A round button with only an icon. `label` is its tooltip and what
 * screen readers say. */
export function IconButton({ icon, label, variant = 'plain', size = 'md', className, ...rest }: Omit<ButtonProps, 'children' | 'icon'> & { icon: LucideIcon; label: string }) {
  return <Button icon={icon} variant={variant} size={size} title={label} aria-label={label} className={className} {...rest} />;
}

export type Tone = 'neutral' | 'accent' | 'ok' | 'warning' | 'critical';

/** Small text on a pill: a short fact (a count, a state, where a setting
 * comes from), never an action. */
export function Badge({ tone = 'neutral', icon, children, title }: { tone?: Tone; icon?: LucideIcon; children: ReactNode; title?: string }) {
  return <span className={cls('k-badge', `k-badge-${tone}`)} title={title}>{icon && <Icon icon={icon} size={11} />}{children}</span>;
}

/** Keys on a Mac, as its keyboards label them. */
const MAC_KEYS: Record<string, string> = { Cmd: '⌘', Command: '⌘', Option: '⌥' };
/** Elsewhere. */
const PC_KEYS: Record<string, string> = { Cmd: 'Super', Command: 'Super', Option: 'Alt' };

/** Keys as people see them: one (`"Super"`), or keys pressed together
 * (`["Ctrl", "F"]`). `Cmd` is ⌘ on a Mac and Super elsewhere. */
export function Kbd({ keys, mac = isMac }: { keys: string | readonly string[]; mac?: boolean }) {
  const list = (typeof keys === 'string' ? [keys] : keys).map((k) => (mac ? MAC_KEYS : PC_KEYS)[k] || k);
  return (
    <span className="k-kbds" aria-label={list.join(' + ')}>
      {list.map((k, i) => <kbd key={i} className="k-kbd" aria-hidden>{k}</kbd>)}
    </span>
  );
}

/** A state as a coloured dot and words. The words always exist: hidden
 * (`showLabel` false), they're the tooltip and what screen readers say,
 * as a state is never shown by colour alone. */
export function StatusDot({ tone, label, showLabel = true, className }: { tone: 'ok' | 'warning' | 'critical' | 'idle' | 'accent'; label: string; showLabel?: boolean; className?: string }) {
  return (
    <span className={cls('k-status', className)} title={showLabel ? undefined : label} role="status" aria-label={showLabel ? undefined : label}>
      <span className={cls('k-dot', `k-dot-${tone}`)} aria-hidden />
      {showLabel && <span className="k-status-label">{label}</span>}
    </span>
  );
}

/** An option that's on or off, as a chip: framed, with a check when on. */
export function Chip({ on, onChange, children, disabled, title }: { on: boolean; onChange: (on: boolean) => void; children: ReactNode; disabled?: boolean; title?: string }) {
  return (
    <button type="button" className={cls('k-chip', on && 'k-on')} aria-pressed={on} disabled={disabled} title={title} onClick={() => onChange(!on)}>
      {on && <Icon icon={Check} size="sm" />}{children}
    </button>
  );
}
