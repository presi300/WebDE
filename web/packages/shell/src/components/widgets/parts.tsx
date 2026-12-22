// What several widgets' settings are made of.

import type { ReactNode } from 'react';

/** A setting: its name, and its control at the end of the line. */
export function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div className="w-setting"><span>{label}{hint && <small className="k-weak">{hint}</small>}</span>{children}</div>;
}
