// A field for code: line numbers, colours, and a mark on the line with a
// mistake. A plain textarea with see-through text lies over the coloured
// text, so typing, selecting, undo and screen readers work as everywhere.

import { useImperativeHandle, useMemo, useRef, type Ref } from 'react';
import { cls } from './Button';

/** A piece of code and what it is (nothing: plain). `name`: one that's given
 * a meaning from outside. */
export interface CodeToken { text: string; kind?: 'comment' | 'keyword' | 'type' | 'number' | 'call' | 'name' }

export interface CodeFieldHandle {
  focus: () => void;
  /** Select a line (from 1) and scroll to it. */
  showLine: (line: number) => void;
}

export function CodeField({ value, onChange, colours, errorLine, invalid, label, describedBy, autoFocus, className, ref }: {
  value: string;
  onChange: (code: string) => void;
  /** The code in pieces; joined, they have to be the code again. */
  colours: (code: string) => CodeToken[];
  errorLine?: number;
  invalid?: boolean;
  label: string;
  /** The id of what's said about it. */
  describedBy?: string;
  autoFocus?: boolean;
  className?: string;
  ref?: Ref<CodeFieldHandle>;
}) {
  const box = useRef<HTMLDivElement>(null), area = useRef<HTMLTextAreaElement>(null);
  const shown = useMemo(() => colours(value).map((t, i) => (t.kind ? <span key={i} className={`k-code-${t.kind}`}>{t.text}</span> : t.text)), [value, colours]);
  const lines = useMemo(() => value.split('\n').length, [value]);
  useImperativeHandle(ref, () => ({
    focus: () => area.current?.focus(),
    showLine: (line) => {
      const el = area.current!, all = el.value.split('\n');
      const from = all.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
      el.focus({ preventScroll: true });
      el.setSelectionRange(from, from + (all[line - 1]?.length ?? 0));
      box.current!.scrollTo({ left: 0, top: (line - 0.5) * (el.offsetHeight / all.length) - box.current!.clientHeight / 2 });
    },
  }), []);
  return (
    <div ref={box} className={cls('k-code', invalid && 'k-invalid', className)}>
      <div className="k-code-lines" aria-hidden>
        {Array.from({ length: lines }, (_, i) => <span key={i} className={i + 1 === errorLine ? 'k-on' : undefined}>{i + 1}</span>)}
      </div>
      <div className="k-code-text">
        {/* (A last line that's empty has no height without the space.) */}
        <pre aria-hidden>{shown}{' '}</pre>
        <textarea ref={area} value={value} aria-label={label} aria-invalid={invalid || undefined} aria-describedby={describedBy} data-autofocus={autoFocus || undefined}
          spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off" wrap="off" onChange={(e) => onChange(e.target.value)} />
      </div>
    </div>
  );
}
