// Settings → Appearance → Colour scheme and accent: WebDE's own colours, the
// system's (Stylix), the ones that come with WebDE, and the user's own, from
// base16 files.

import { useRef, useState } from 'react';
import { FileText, Palette } from 'lucide-react';
import { Button, Dialog, OptionCards, Swatches, type CardOption } from '@webde/kit';
import { ACCENTS, DEFAULT_CONFIG, shell, useShell, type Theme } from '../../shell/config';
import { BASE, BUILT_IN_SCHEMES, parseScheme, sameColors, schemeAccents, WEBDE_SCHEME, withScheme, type Scheme } from '../../shell/schemes';
import { setShell, useLabel } from './controls';
import { ThemePreview } from './previews';

/** What choosing a card sets. */
type Colors = Pick<Theme, 'mode' | 'scheme' | 'accent'>;
interface Choice extends Colors { id: string; label: string; note?: string; own?: boolean }

const colorsOf = (scheme: Scheme, mode: Theme['mode']): Colors => ({ mode, scheme, accent: scheme.colors[BASE.blue] });
const OWN = 'own/';

function choices(t: Theme): Choice[] {
  const { accent } = DEFAULT_CONFIG.theme, system = shell.defaults.theme;
  const list: Choice[] = [
    { id: 'dark', label: 'Dark', mode: 'dark', scheme: WEBDE_SCHEME, accent },
    { id: 'light', label: 'Light', mode: 'light', scheme: WEBDE_SCHEME, accent },
  ];
  if (system.scheme.colors.length) list.push({ id: 'system', label: system.scheme.name, note: 'From the system', mode: t.mode, scheme: system.scheme, accent: system.accent });
  for (const [id, s] of Object.entries(BUILT_IN_SCHEMES)) list.push({ id, label: s.name, ...colorsOf(s, t.mode) });
  for (const s of t.schemes) list.push({ id: OWN + s.name, label: s.name, own: true, ...colorsOf(s, t.mode) });
  // (The system's of before, say, chosen while it was.)
  if (t.scheme.colors.length && !list.some((c) => sameColors(c.scheme, t.scheme))) list.push({ id: 'now', label: t.scheme.name, ...colorsOf(t.scheme, t.mode) });
  return list;
}

const use = ({ mode, scheme, accent }: Colors) => setShell((c) => { Object.assign(c.theme, { mode, scheme, accent }); });

export function ColorScheme() {
  const t = useShell().theme;
  const [adding, setAdding] = useState(false);
  const all = choices(t);
  const chosen = t.scheme.colors.length ? all.find((c) => sameColors(c.scheme, t.scheme))!.id : t.mode;
  const options: CardOption<string>[] = all.map((c) => ({
    value: c.id, label: c.label, description: c.note, fixed: !c.own,
    preview: <ThemePreview name={c.label} theme={{ ...t, mode: c.mode, scheme: c.scheme, accent: c.id === chosen ? t.accent : c.accent }} />,
  }));
  return (
    <div className="set-stack">
      <OptionCards value={chosen} options={options} minWidth={170} label={useLabel()} onChange={(id) => use(all.find((c) => c.id === id)!)}
        onRemove={(id) => {
          // Removed while in use: the defaults' colours again.
          if (id === chosen) use(shell.defaults.theme);
          setShell((c) => { c.theme.schemes = c.theme.schemes.filter((s) => OWN + s.name !== id); });
        }} />
      <div className="set-actions"><Button icon={Palette} onClick={() => setAdding(true)}>Add a scheme…</Button></div>
      {adding && <AddScheme onClose={() => setAdding(false)} />}
    </div>
  );
}

/** A base16 file from this device, or its text. */
function AddScheme({ onClose }: { onClose: () => void }) {
  const t = useShell().theme;
  const file = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  let made: Scheme | null = null, problem = '';
  if (text.trim()) try { made = parseScheme(text); } catch (e) { problem = (e as Error).message; }
  const add = () => {
    if (!made) return;
    const { list, added } = withScheme(t.schemes, made);
    setShell((c) => { c.theme.schemes = list; Object.assign(c.theme, colorsOf(added, c.theme.mode)); });
    onClose();
  };
  return (
    <Dialog title="Add a colour scheme" onClose={onClose} actions={<>
      <Button icon={FileText} variant="plain" onClick={() => file.current?.click()}>Choose a file…</Button>
      <span className="set-grow" />
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={!made} onClick={add}>Add</Button>
    </>}>
      <div className="set-column">
        <input ref={file} type="file" accept=".yaml,.yml,.json,.txt" hidden aria-label="Scheme file" onChange={(e) => { e.target.files?.[0]?.text().then(setText); e.target.value = ''; }} />
        <p className="k-weak">Paste a base16 scheme, or choose a scheme file.</p>
        <span className="k-field k-textarea"><textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} data-autofocus aria-label="Scheme" aria-invalid={!!problem} placeholder={'name: "My scheme"\nbase00: "1e1e26"\nbase01: "272732"\n…'} /></span>
        {problem && <p className="k-error" role="alert">{problem}</p>}
        {made && <div className="set-scheme-made"><ThemePreview name={made.name} theme={{ ...t, ...colorsOf(made, t.mode) }} /><b>{made.name}</b></div>}
      </div>
    </Dialog>
  );
}

export function Accent() {
  const t = useShell().theme;
  return <Swatches value={t.accent} colors={t.scheme.colors.length ? schemeAccents(t.scheme) : ACCENTS} label={useLabel()} custom onChange={(a) => setShell((c) => { c.theme.accent = a; })} />;
}
