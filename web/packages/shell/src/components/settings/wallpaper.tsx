// Settings → Appearance → Wallpaper: the saved ones as pictures, and adding
// more: installed on the server, any picture in its files (or uploaded from
// this device, with the file dialog), by link or colour, or as a shader.

import { lazy, Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CodeXml, FolderOpen, Image as ImageIcon, Link, TriangleAlert } from 'lucide-react';
import { api, toasts, wallpaperUrl, type FileDialogReq } from '@webde/client';
import { Button, Dialog, EmptyState, OptionCards, TextField, type CardOption } from '../../kit';
import { useShell } from '../../shell/config';
import { BUILT_IN, ownFile, ownShader, shaderOf, wallpaperCss, wallpaperName, without, type SavedWallpaper } from '../../shell/wallpapers';
import { FileDialog } from '../dialogs/FileDialog';
import { ShaderPicture } from '../saver/ShaderPicture';
import { setShell, useLabel } from './controls';
import { useSession } from './state';

// Seldom needed: loaded when it's first opened.
const ShaderDialog = lazy(() => import('./ShaderDialog'));

const PICTURES = ['png', 'jpg', 'jpeg', 'webp', 'avif', 'svg', 'gif', 'bmp', 'tif', 'tiff', 'jxl'].map((e) => `*.${e}`);

/** Add one and use it (one that's in the list already: use it). */
const add = (w: SavedWallpaper) => setShell(({ theme }) => {
  if (!theme.wallpapers.some((x) => x.value === w.value)) theme.wallpapers = [...theme.wallpapers, w];
  theme.wallpaper = w.value;
});

const picture = (value: string) => {
  const shader = shaderOf(value);
  return shader ? <ShaderPicture id={shader} value={value} className="set-wallpaper" lively /> : <span className="set-wallpaper" style={{ background: wallpaperCss(value, true) }} />;
};
const isOwn = (value: string) => ownFile(shaderOf(value) ?? '') !== null;
const description = (value: string) => (isOwn(value) ? 'Your shader' : shaderOf(value) ? 'Animated' : undefined);

export function Wallpaper() {
  const t = useShell().theme;
  const [adding, setAdding] = useState<'server' | 'file' | 'link' | 'shader' | SavedWallpaper | null>(null);
  const close = () => setAdding(null);
  return (
    <div className="set-stack">
      <OptionCards value={t.wallpaper} minWidth={112} label={useLabel()}
        options={t.wallpapers.map((w) => ({ value: w.value, label: w.name, description: description(w.value), preview: picture(w.value), editable: isOwn(w.value) }))}
        onEdit={(v) => setAdding(t.wallpapers.find((w) => w.value === v) ?? null)}
        onChange={(v) => setShell((c) => { c.theme.wallpaper = v; })}
        onRemove={(v) => setShell((c) => {
          const left = without(c.theme.wallpapers, c.theme.wallpaper, v);
          c.theme.wallpapers = left.list;
          c.theme.wallpaper = left.current;
        })} />
      <div className="set-actions">
        <Button icon={ImageIcon} onClick={() => setAdding('server')}>Add from the server…</Button>
        <Button icon={Link} onClick={() => setAdding('link')}>Add a link or colour…</Button>
        <Button icon={CodeXml} onClick={() => setAdding('shader')}>Add a shader…</Button>
      </div>
      {adding === 'server' && <FromServer saved={t.wallpapers} onClose={close} onBrowse={() => setAdding('file')} />}
      {adding === 'file' && <FromFile onClose={close} />}
      {adding === 'link' && <FromLink onClose={close} />}
      {adding === 'shader' && <Suspense fallback={null}><ShaderDialog onClose={close} onDone={(w) => { add(w); close(); }} /></Suspense>}
      {adding && typeof adding === 'object' && (
        <Suspense fallback={null}>
          <ShaderDialog edit={adding} onClose={close} onDone={(w) => {
            setShell(({ theme }) => { theme.wallpapers = theme.wallpapers.map((x) => (x.value === w.value ? w : x)); });
            close();
          }} />
        </Suspense>
      )}
    </div>
  );
}

/** The wallpapers installed on the server, and the built-in ones and the
 * user's shaders that aren't in the list. */
function FromServer({ saved, onClose, onBrowse }: { saved: SavedWallpaper[]; onClose: () => void; onBrowse: () => void }) {
  const [installed, setInstalled] = useState<SavedWallpaper[] | null>(null);
  const [error, setError] = useState('');
  const [chosen, setChosen] = useState('');
  useEffect(() => {
    Promise.all([api.shaders(), api.wallpapers()]).then(([shaders, pictures]) => setInstalled([
      ...shaders.map((s) => ({ name: s.name, value: ownShader(s.file) })),
      ...pictures.map((w) => ({ name: w.name, value: wallpaperUrl(w.path) })),
    ]), (e) => { setError(String(e?.message || e)); setInstalled([]); });
  }, []);
  const there = (w: SavedWallpaper) => saved.some((s) => s.value === w.value);
  const all = installed && [...BUILT_IN, ...installed].filter((w) => !there(w));
  const options: CardOption<string>[] = (all ?? []).map((w) => ({
    value: w.value, label: w.name, description: description(w.value),
    // (Pictures load as they're scrolled to: there can be hundreds.)
    preview: shaderOf(w.value) || BUILT_IN.includes(w) ? picture(w.value) : <img className="set-wallpaper" loading="lazy" alt="" src={`${w.value}&size=480`} />,
  }));
  const done = () => {
    const w = all?.find((x) => x.value === chosen);
    if (w) { add(w); onClose(); }
  };
  return (
    <Dialog title="Add a wallpaper from the server" size="lg" onClose={onClose} actions={<>
      <Button icon={FolderOpen} variant="plain" onClick={onBrowse}>Browse files…</Button>
      <span className="set-grow" />
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={!chosen} onClick={done}>Add</Button>
    </>}>
      {!all ? <p className="k-weak">Looking for wallpapers…</p>
        : error ? <EmptyState icon={TriangleAlert} tone="critical" title="Couldn’t list the wallpapers">{error}</EmptyState>
          : options.length ? <OptionCards label="Wallpapers on the server" value={chosen} options={options} minWidth={150} onChange={setChosen} />
            : <EmptyState icon={ImageIcon} title={installed?.length ? 'You’ve added them all' : 'No wallpapers are installed'}>Browse files to use any picture on the server, or one from this device.</EmptyState>}
    </Dialog>
  );
}

/** Any picture, with the file dialog apps get. */
function FromFile({ onClose }: { onClose: () => void }) {
  const s = useSession();
  const [request, setRequest] = useState<FileDialogReq | null>(null);
  useEffect(() => {
    s.rpc<{ places: { path: string; icon: string }[] }>({ t: 'fs_places' }).then(({ places }) => {
      const at = (icon: string) => places.find((p) => p.icon === icon)?.path;
      setRequest({
        id: 0, mode: 'open', app: '', title: 'Choose a wallpaper', accept: 'Add', multiple: false, directory: false,
        filters: [{ name: 'Pictures', globs: PICTURES, mimes: [] }], filter: 0, choices: [],
        folder: at('folder-pictures') ?? null, name: null, file: null, home: at('user-home') ?? '/',
      });
    }, (e) => { toasts.show(`Couldn’t open the file dialog: ${e.message || e}`, 5000, 'critical'); onClose(); });
  }, []);
  const done = async (paths: string[] | null) => {
    onClose();
    if (!paths) return;
    const value = wallpaperUrl(paths[0]);
    try {
      await api.checkWallpaper(paths[0]);
      add({ name: wallpaperName(value), value });
    } catch (e: any) {
      toasts.show(`Can’t use ${paths[0].split('/').pop()}: ${e.message || e}`, 5000, 'critical');
    }
  };
  // (Over the whole page: Settings' window would clip it.)
  return request && createPortal(<FileDialog s={s} d={request} onDone={done} />, document.body);
}

/** Whether a picture loads from `url`. */
const loads = (url: string) => new Promise<boolean>((done) => {
  const i = new Image();
  i.onload = () => done(true);
  i.onerror = () => done(false);
  i.src = url;
});

function FromLink({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const [checking, setChecking] = useState(false);
  const submit = async () => {
    const value = text.trim();
    if (!value || checking) return;
    if (/^(https?:|data:)/i.test(value)) {
      setChecking(true);
      const ok = await loads(value);
      setChecking(false);
      if (!ok) { setProblem('No picture loads from this link. It has to lead to the picture itself, not to a page with it.'); return; }
    } else if (!CSS.supports('background', value)) {
      setProblem('That’s neither a link nor a colour. Links start with https://, colours look like #2c4a52 or teal.');
      return;
    }
    add({ name: wallpaperName(value), value });
    onClose();
  };
  return (
    <Dialog title="Add a link or colour" size="sm" onClose={onClose} actions={<>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={!text.trim() || checking} onClick={submit}>{checking ? 'Checking…' : 'Add'}</Button>
    </>}>
      <form className="set-column" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <TextField value={text} onChange={(v) => { setText(v); setProblem(''); }} invalid={!!problem} aria-label="Link or colour" data-autofocus placeholder="https://… or #2c4a52" />
        {problem ? <p className="k-error" role="alert">{problem}</p> : <p className="k-weak">A picture’s link, a colour, or any CSS background. Each browser loads a link’s picture itself.</p>}
      </form>
    </Dialog>
  );
}
