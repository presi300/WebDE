// Controls for the common kinds of setting, made from where the value is
// kept: each gives the setting its Control (and its choices, for search).

import { createContext, useContext, type ReactNode } from 'react';
import { getPath } from '@webde/client';
import { OptionCards, Select, Slider, TextArea, TextField, Toggle, type CardOption } from '@webde/kit';
import { shell, useShell, type ShellConfig } from '../../shell/config';
import { useServer } from './state';
import type { SettingDef } from './model';

/** The setting's label, for the control's screen-reader name. */
export const LabelContext = createContext('');
export const useLabel = () => useContext(LabelContext);

export type Options<T extends string> = readonly (readonly [T, string])[];
type Made = Pick<SettingDef, 'Control' | 'choices'>;
type MadeServer = Made & Pick<SettingDef, 'keys' | 'scope'>;

export const setShell = (fn: (c: ShellConfig) => void) => shell.update((c) => { fn(c); return c; });

const labels = <T extends string>(o: Options<T>) => o.map(([, l]) => l);

// ------------------------------------------------------------ the shell's

export function shellSelect<T extends string>(get: (c: ShellConfig) => T, put: (c: ShellConfig, v: T) => void, options: Options<T>): Made {
  return {
    choices: labels(options),
    Control: () => <Select value={get(useShell())} options={options} label={useLabel()} onChange={(v) => setShell((c) => put(c, v))} />,
  };
}

/** One of a few choices as cards, each with a picture made from the
 * shell's settings as they are (`preview`). */
export function shellCards<T extends string>(get: (c: ShellConfig) => T, put: (c: ShellConfig, v: T) => void, options: readonly CardOption<T>[],
  { preview, columns, minWidth }: { preview?: (v: T, c: ShellConfig) => ReactNode; columns?: number; minWidth?: number } = {}): Made {
  return {
    choices: options.map((o) => o.label),
    Control: () => {
      const c = useShell();
      const shown = preview ? options.map((o) => ({ ...o, preview: preview(o.value, c) })) : options;
      return <OptionCards value={get(c)} options={shown} columns={columns} minWidth={minWidth} label={useLabel()} onChange={(v) => setShell((x) => put(x, v))} />;
    },
  };
}

export function shellToggle(get: (c: ShellConfig) => boolean, put: (c: ShellConfig, v: boolean) => void): Made {
  return { Control: () => <Toggle value={get(useShell())} label={useLabel()} onChange={(v) => setShell((c) => put(c, v))} /> };
}

export function shellSlider(get: (c: ShellConfig) => number, put: (c: ShellConfig, v: number) => void, min: number, max: number, step: number, format: (v: number) => string): Made {
  return {
    Control: () => <Slider value={get(useShell())} min={min} max={max} step={step} label={useLabel()} format={format}
      onChange={(v) => setShell((c) => put(c, v))} />,
  };
}

// ------------------------------------------------------------ the server's (config.toml)

export function serverToggle(key: string): MadeServer {
  return {
    scope: 'server', keys: [key],
    Control: () => { const s = useServer(); return <Toggle value={!!getPath(s.draft, key)} label={useLabel()} onChange={(v) => s.set(key, v)} />; },
  };
}

/** `old`: what values from before are now. */
export function serverSelect<T extends string>(key: string, options: Options<T>, fallback: T, old: Record<string, T> = {}): MadeServer {
  return {
    scope: 'server', keys: [key], choices: labels(options),
    Control: () => {
      const s = useServer();
      const v = getPath(s.draft, key) as T;
      return <Select value={old[v] ?? (v || fallback)} options={options} label={useLabel()} onChange={(v) => s.set(key, v)} />;
    },
  };
}

/** Text; `nullable`: empty means "not set" (null). */
export function serverText(key: string, placeholder?: string, nullable = false): MadeServer {
  return {
    scope: 'server', keys: [key],
    Control: () => {
      const s = useServer();
      return <TextField value={String(getPath(s.draft, key) ?? '')} placeholder={placeholder} aria-label={useLabel()}
        onCommit={(v) => s.set(key, v.trim() || (nullable ? null : ''))} />;
    },
  };
}

/** A number; `unit` says of what, after the field. */
export function serverNumber(key: string, min: number, max: number, fallback: number, unit?: string): MadeServer {
  return {
    scope: 'server', keys: [key],
    Control: () => {
      const s = useServer();
      const label = useLabel();
      return <>
        <TextField className="set-number" type="number" min={min} max={max} value={String(getPath(s.draft, key) ?? '')} aria-label={unit ? `${label}, in ${unit}` : label}
          onCommit={(v) => { const n = Number(v); s.set(key, Number.isFinite(n) && v.trim() ? Math.max(min, Math.min(max, n)) : fallback); }} />
        {unit && <span className="k-weak">{unit}</span>}
      </>;
    },
  };
}

/** Sentences, over several lines. */
export function serverProse(key: string, placeholder?: string, rows = 4): MadeServer {
  return {
    scope: 'server', keys: [key],
    Control: () => {
      const s = useServer();
      return <TextArea prose rows={rows} value={String(getPath(s.draft, key) ?? '')} placeholder={placeholder} label={useLabel()} onCommit={(v) => s.set(key, v.trim())} />;
    },
  };
}

/** A list of names or commands, one per line. */
export function serverLines(key: string, placeholder?: string, rows = 3): MadeServer {
  return {
    scope: 'server', keys: [key],
    Control: () => {
      const s = useServer();
      const list = (getPath(s.draft, key) as string[] | undefined) || [];
      return <TextArea rows={rows} value={list.join('\n')} placeholder={placeholder} label={useLabel()}
        onCommit={(v) => s.set(key, v.split('\n').map((l) => l.trim()).filter(Boolean))} />;
    },
  };
}
