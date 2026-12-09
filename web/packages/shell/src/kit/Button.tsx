// Icons and buttons.

import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Check, type LucideIcon } from 'lucide-react';

export type { LucideIcon };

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

/** Small text on a pill: a count, a state, where a setting comes from. */
export function Badge({ tone = 'neutral', children, title }: { tone?: 'neutral' | 'accent' | 'ok' | 'warning' | 'critical'; children: ReactNode; title?: string }) {
  return <span className={cls('k-badge', `k-badge-${tone}`)} title={title}>{children}</span>;
}

/** An option that's on or off, as a chip: framed, with a check when on. */
export function Chip({ on, onChange, children, disabled, title }: { on: boolean; onChange: (on: boolean) => void; children: ReactNode; disabled?: boolean; title?: string }) {
  return (
    <button type="button" className={cls('k-chip', on && 'k-on')} aria-pressed={on} disabled={disabled} title={title} onClick={() => onChange(!on)}>
      {on && <Icon icon={Check} size="sm" />}{children}
    </button>
  );
}
