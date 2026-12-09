// A card over the desktop: what happened, and what to do. Session notices,
// the session picker, and the login and lock screens.

import type { ReactNode } from 'react';
import { cls, Icon, type LucideIcon } from '../kit';

export function NoticeCard({ icon, tone = 'neutral', title, children, actions, soft, className }: {
  icon: LucideIcon;
  tone?: 'neutral' | 'accent' | 'critical';
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  /** A lighter backdrop (nothing went wrong). */
  soft?: boolean;
  className?: string;
}) {
  return (
    <div className={cls('session-notice blocking', soft && 'soft')}>
      <div className={cls('k-panel notice-card', className)} role="alertdialog" aria-label={title}>
        <span className={cls('notice-icon', tone !== 'neutral' && tone)}><Icon icon={icon} size={22} /></span>
        <h2>{title}</h2>
        {children}
        {actions && <div className="notice-actions">{actions}</div>}
      </div>
    </div>
  );
}
