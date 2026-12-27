// How far something is that takes a while: a bar with words.

import type { ReactNode } from 'react';

/** `value`: 0 to 1; null: it isn't known, only that it goes on. `children`:
 * at the end, such as a button that cancels. */
export function Progress({ label, value, detail, children }: { label: string; value: number | null; detail?: string; children?: ReactNode }) {
  const percent = value === null ? undefined : Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div className="k-progress">
      <div className="k-progress-main">
        <div className="k-progress-words"><span>{label}</span>{detail && <small>{detail}</small>}</div>
        <div className="k-progress-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <span style={percent === undefined ? undefined : { width: `${percent}%` }} />
        </div>
      </div>
      {children}
    </div>
  );
}
