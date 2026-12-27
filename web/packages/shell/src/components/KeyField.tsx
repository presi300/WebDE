// A field for a key combination: click it, then press the keys (as the
// client library's shortcuts write them, "Ctrl+Shift+KeyT").

import { useState } from 'react';
import { comboOf, keyNames } from '@webde/client';
import { cls, Kbd } from '@webde/kit';

/** Records a key combination: click (or Enter), then press the keys. A
 * modifier on its own counts once it's let go ("Super"); Escape cancels;
 * Backspace or Delete alone clears. Its keys never reach shortcuts or apps
 * (`data-key-capture`). */
export function KeyField({ value, onChange, label, placeholder = 'Click to set', className }: {
  value: string; onChange: (keys: string) => void; label: string; placeholder?: string; className?: string;
}) {
  const [listening, setListening] = useState(false);
  const [pending, setPending] = useState('');
  const stop = (keys?: string) => {
    setListening(false);
    setPending('');
    if (keys !== undefined) onChange(keys);
  };
  return (
    <button type="button" className={cls('k-field', 'k-keyfield', listening && 'k-listening', className)} data-key-capture
      aria-label={`${label}: ${value ? keyNames(value).join(' + ') : 'none'}`} aria-pressed={listening}
      onClick={() => setListening(!listening)} onBlur={() => stop()}
      onKeyDown={(e) => {
        if (!listening) return;
        e.preventDefault();
        e.stopPropagation();
        const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
        if (e.code === 'Escape' && plain) { stop(); return; }
        if ((e.code === 'Backspace' || e.code === 'Delete') && plain) { stop(''); return; }
        const keys = comboOf(e.nativeEvent);
        if (/^(Control|Alt|Shift|Meta|OS)(Left|Right)$/.test(e.code)) setPending(keys);
        else stop(keys);
      }}
      onKeyUp={(e) => {
        if (!listening || !pending) return;
        e.preventDefault();
        stop(pending);
      }}>
      {listening ? (pending ? <Kbd keys={keyNames(pending)} /> : <span className="k-weak">Press the keys…</span>)
        : value ? <Kbd keys={keyNames(value)} /> : <span className="k-weak">{placeholder}</span>}
    </button>
  );
}
