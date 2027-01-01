// File dialogs apps ask for (the FileChooser portal): open, save, or pick a
// folder, among the session's files. The search finds names in the folder
// shown and in the folders below it. "Upload from this device" puts files
// from the browser's machine in the folder shown and picks them. The shell
// uses it too, with a request of its own (`onDone`).

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp, Download, Eye, EyeOff, File, FileArchive, FileAudio, FileImage, FileText, FileVideo, Folder, FolderOpen, FolderPlus,
  HardDrive, House, SearchX, Image as ImageIcon, Monitor, Music, TriangleAlert, Upload, Video, X, type LucideIcon,
} from 'lucide-react';
import { type FileDialogReq, returnFocusToApp, type Session, TITLEBAR_H, toasts, type Win } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, EmptyState, Highlight, Icon, IconButton, NavList, PathField, scrollToShow, SearchField, Select, SidebarLayout, TextField, Toggle, Toolbar } from '@webde/kit';
import { ask, confirmDialog } from '../ui';
import { onWindow } from '../windows/Windows';

/** A file or folder: in the folder shown (`path` is its name), or found
 * by the search below it (`path` is relative to the folder shown). */
interface Entry { name: string; path: string; dir: boolean; size: number; mtime: number }
interface Place { name: string; path: string; icon: string; bookmark?: boolean }

/** Over the whole desktop: the dialogs of no window that's here. */
export function FileDialogs({ s }: { s: Session }) {
  useEmitter(s);
  const d = s.fileDialogs.find((x) => !onWindow(s, x));
  return d ? (
    <div className="file-dialog-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) s.fileDialogDone(d.id, null); }}>
      <FileDialog key={d.id} s={s} d={d} />
    </div>
  ) : null;
}

/** Least room left between a dialog and the desktop's edges. */
const EDGE = 12;

/** On the window that asked, which waits for it (`Session.isBlocked`): in its
 * middle, moved so all of it is on the desktop. The other windows can be used. */
export function WindowFileDialog({ s, w, d, active }: { s: Session; w: Win; d: FileDialogReq; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const area = s.workArea, box = s.contentSize(w), bar = s.hasTitlebar(w) ? TITLEBAR_H : 0;
  const width = Math.min(860, area.w - 2 * EDGE), height = Math.min(600, area.h - 2 * EDGE);
  // Where it opens, from the window's corner; from there it goes with the
  // window, also partly off the desktop, as the window does.
  const [at, setAt] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    const within = (v: number, from: number, room: number, own: number) => Math.max(from + EDGE, Math.min(v, from + room - EDGE - own));
    setAt({
      x: Math.round(within(w.x + (box.w - width) / 2, area.x, area.w, width) - w.x),
      y: Math.round(within(w.y + bar + (box.h - height) / 2, area.y, area.h, height) - w.y),
    });
  }, [area.x, area.y, area.w, area.h, box.w, box.h, bar]);
  // The keyboard comes back to where it was in the dialog with the window.
  const last = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!active || !el || el.contains(document.activeElement)) return;
    const to = last.current?.isConnected ? last.current : el.querySelector<HTMLElement>('[data-autofocus]');
    to?.focus({ preventScroll: true });
  }, [active, w.bell]);
  return (
    <div ref={ref} className="file-dialog-on-window" onFocus={(e) => { last.current = e.target; }}
      style={{ left: at.x, top: at.y, width, height }}>
      <FileDialog s={s} d={d} quiet={!active} onDrag={w.maximized || w.fullscreen ? undefined : (e) => s.beginMove(w, e)} />
    </div>
  );
}

const join = (dir: string, name: string) => (dir.endsWith('/') ? dir + name : `${dir}/${name}`);
const parentOf = (p: string) => (p === '/' ? '/' : p.replace(/\/[^/]*\/?$/, '') || '/');

/** Common types for filters given by MIME type. */
const MIME_EXT: Record<string, string[]> = {
  'image/': ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'tif', 'tiff', 'ico', 'heic', 'jxl'],
  'audio/': ['mp3', 'ogg', 'oga', 'opus', 'flac', 'wav', 'm4a', 'aac', 'wma'],
  'video/': ['mp4', 'mkv', 'webm', 'avi', 'mov', 'm4v', 'wmv', 'ogv'],
  'text/plain': ['txt', 'log', 'md', 'conf', 'ini', 'csv'],
  'text/': ['txt', 'md', 'csv', 'html', 'htm', 'css', 'js', 'ts', 'json', 'xml', 'yaml', 'yml', 'toml', 'py', 'rs', 'c', 'h', 'cpp', 'sh'],
  'application/pdf': ['pdf'],
  'application/zip': ['zip'],
  'application/json': ['json'],
};

/** Whether `name` passes a filter; null when it can't be told (an
 * unknown MIME type): then everything shows. */
function matcher(f: FileDialogReq['filters'][number] | undefined): ((name: string) => boolean) | null {
  if (!f) return null;
  const res: RegExp[] = f.globs.map((g) => new RegExp('^' + g.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i'));
  const exts: string[] = [];
  for (const m of f.mimes) {
    if (m === '*/*' || m === 'application/octet-stream') return null;
    const known = MIME_EXT[m] || MIME_EXT[m.replace(/\/.*/, '/')];
    if (!known) return null;
    exts.push(...known);
  }
  if (!res.length && !exts.length) return null;
  return (name) => res.some((r) => r.test(name)) || exts.includes(name.slice(name.lastIndexOf('.') + 1).toLowerCase());
}

/** Lucide icons for places (by their XDG icon name) and kinds of file. */
const PLACE_ICONS: Record<string, LucideIcon> = {
  'user-home': House, 'user-desktop': Monitor, 'folder-documents': FileText, 'folder-download': Download,
  'folder-music': Music, 'folder-pictures': ImageIcon, 'folder-videos': Video, 'drive-harddisk': HardDrive,
};
const KIND_ICONS: Record<string, LucideIcon> = {
  folder: Folder, image: FileImage, audio: FileAudio, video: FileVideo, pdf: FileText, archive: FileArchive, text: FileText, file: File,
};

function kindOf(e: { name: string; dir: boolean }) {
  if (e.dir) return 'folder';
  const ext = e.name.slice(e.name.lastIndexOf('.') + 1).toLowerCase();
  if (['zip', 'tar', 'gz', 'xz', 'zst', '7z', 'rar', 'bz2'].includes(ext)) return 'archive';
  for (const [m, list] of Object.entries(MIME_EXT)) {
    if (!list.includes(ext)) continue;
    if (m === 'application/pdf') return 'pdf';
    if (m.startsWith('image')) return 'image';
    if (m.startsWith('audio')) return 'audio';
    if (m.startsWith('video')) return 'video';
    if (m.startsWith('text')) return 'text';
  }
  return 'file';
}

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(0)} KB` : n < 1 << 30 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${(n / (1 << 30)).toFixed(1)} GB`);
const when = (t: number) => {
  const d = new Date(t * 1000), now = new Date();
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString();
};

/** Waiting this long after the last key before searching. */
const SEARCH_DELAY_MS = 250;

/** `onDone`: the shell's own request, answered here (null: cancelled), not
 * to an app. `quiet`: it opens without taking the keyboard. `onDrag`: its
 * header was grabbed. */
export function FileDialog({ s, d, onDone, quiet, onDrag }: {
  s: Session; d: FileDialogReq; onDone?: (paths: string[] | null) => void; quiet?: boolean; onDrag?: (e: React.PointerEvent) => void;
}) {
  const save = d.mode !== 'open';
  const pickDir = d.directory || d.mode === 'save_files';
  const [dir, setDir] = useState(d.folder || d.home || '/');
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState('');
  const [places, setPlaces] = useState<Place[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [name, setName] = useState(d.name || '');
  const [filter, setFilter] = useState<number>(d.filter ?? 0);
  const [hidden, setHidden] = useState(false);
  const [path, setPath] = useState('');
  const [choices, setChoices] = useState<Record<string, string>>(() => Object.fromEntries(d.choices.map((c) => [c.id, c.default])));
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ query: string; entries: Entry[]; complete: boolean } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const pathRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const upload = useRef<HTMLInputElement>(null);

  const go = (path: string) => { setQuery(''); setDir(path); };
  const load = (path: string) => {
    setEntries(null);
    setError('');
    s.rpc<{ path: string; entries: Omit<Entry, 'path'>[]; error?: string }>({ t: 'fs_list', path, hidden }).then((r) => {
      if (r.error) { setError(r.error); setEntries([]); return; }
      setEntries(r.entries.map((e) => ({ ...e, path: e.name })));
    }, (e) => setError(String(e.message || e)));
  };
  useEffect(() => { load(dir); setSel([]); }, [dir, hidden]);
  /** The folder shown as it's typed: from `~` when it's in the home folder. */
  const typed = (p: string) => {
    const t = d.home && (p === d.home || p.startsWith(d.home + '/')) ? '~' + p.slice(d.home.length) : p;
    return t.endsWith('/') ? t : t + '/';
  };
  useEffect(() => setPath(typed(dir)), [dir]);
  /** A path typed from the folder shown. */
  const abs = (p: string) => (p.startsWith('/') ? p : join(dir, p));
  useEffect(() => { s.rpc<{ places: Place[] }>({ t: 'fs_places' }).then((r) => setPlaces(r.places), () => {}); }, []);
  // The search: in the folder shown and below it (the session looks).
  useEffect(() => {
    const q = query.trim();
    setSel([]);
    if (!q) { setFound(null); return; }
    let stale = false;
    const t = setTimeout(() => {
      s.rpc<{ entries: Entry[]; complete: boolean }>({ t: 'fs_find', path: dir, query: q, hidden })
        .then((r) => { if (!stale) setFound({ query: q, entries: r.entries, complete: r.complete }); }, () => {});
    }, SEARCH_DELAY_MS);
    return () => { stale = true; clearTimeout(t); };
  }, [query, dir, hidden]);
  // Saving: the name is selected but for its extension, ready to type over.
  useEffect(() => {
    const el = nameRef.current;
    if (el) {
      const dot = name.lastIndexOf('.');
      el.setSelectionRange(0, dot > 0 ? dot : name.length);
    }
    if (!quiet) (el ?? listRef.current)?.focus({ preventScroll: true });
    return () => { setTimeout(returnFocusToApp); };
  }, []);

  const test = useMemo(() => matcher(d.filters[filter]), [d.filters, filter]);
  const searching = !!query.trim();
  const shown = useMemo(() => ((searching ? found?.entries : entries) || [])
    .filter((e) => e.dir || (!pickDir && (!test || test(e.name))))
    .sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      // Found ones: nearest first.
      const depth = (e: Entry) => e.path.split('/').length;
      return depth(a) - depth(b) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    }), [entries, found, searching, test, pickDir]);
  useEffect(() => { scrollToShow(listRef.current, listRef.current?.querySelector('.fd-entry.selected')); }, [sel]);

  const finish = (paths: string[] | null) => (onDone ? onDone(paths) : s.fileDialogDone(d.id, paths, choices, d.filters.length ? filter : null));
  const full = (e: Entry) => join(dir, e.path);
  const byPath = (p: string) => shown.find((e) => e.path === p);

  /** Of these names, what's in a folder: asked now, as the list shown
   * leaves out hidden files and the end of a long one, and may not be
   * there yet. */
  const existing = async (folder: string, names: string[]) => {
    const r = await s.rpc<{ entries: { name: string; dir: boolean }[] }>({ t: 'fs_list', path: folder, hidden: true, names });
    // (A session from an older WebDE answers with the whole folder.)
    return r.entries.filter((e) => names.includes(e.name));
  };
  const accepting = useRef(false);
  const accept = async () => {
    if (accepting.current) return;
    accepting.current = true;
    try { await tryAccept(); } catch (e) {
      toasts.show(`Couldn’t check whether the file already exists: ${e instanceof Error ? e.message : e}`, 5000, 'critical');
    } finally { accepting.current = false; }
  };
  const tryAccept = async () => {
    if (pickDir) {
      const one = sel.length === 1 ? byPath(sel[0]) : undefined;
      const folder = one?.dir ? full(one) : dir;
      if (d.mode === 'save_files') {
        const clash = (await existing(folder, d.files || [])).map((e) => e.name);
        if (clash.length && !(await confirmDialog('Replace files?', `${clash.join(', ')} already exist${clash.length === 1 ? 's' : ''} in this folder. Replacing overwrites the contents.`, 'Replace', true))) return;
        finish((d.files || []).map((f) => join(folder, f)));
      } else finish([folder]);
      return;
    }
    if (save) {
      const n = name.trim();
      if (!n) { nameRef.current?.focus(); return; }
      if (n.includes('/')) { toasts.show('A name can’t contain “/”.'); return; }
      const [there] = await existing(dir, [n]);
      if (there?.dir) { go(join(dir, n)); return; }
      if (there && !(await confirmDialog(`Replace “${n}”?`, 'A file with this name already exists in this folder. Replacing it overwrites its contents.', 'Replace', true))) return;
      finish([join(dir, n)]);
      return;
    }
    const one = sel.length === 1 ? byPath(sel[0]) : undefined;
    if (one?.dir) { go(full(one)); return; }
    const files = sel.map(byPath).filter((e): e is Entry => !!e && !e.dir);
    if (files.length) finish(files.map(full));
  };

  const click = (e: Entry, ev: React.MouseEvent) => {
    if (d.multiple && (ev.ctrlKey || ev.metaKey)) setSel((x) => (x.includes(e.path) ? x.filter((n) => n !== e.path) : [...x, e.path]));
    else if (d.multiple && ev.shiftKey && sel.length) {
      const paths = shown.map((x) => x.path);
      const a = paths.indexOf(sel[sel.length - 1]), b = paths.indexOf(e.path);
      setSel(paths.slice(Math.min(a, b), Math.max(a, b) + 1));
    } else setSel([e.path]);
    if (save && !e.dir && !pickDir) {
      setName(e.name);
      // A file found below: saving goes next to it.
      if (e.path !== e.name) go(parentOf(full(e)));
    }
  };
  const open = (e: Entry) => {
    if (e.dir) go(full(e));
    else if (!save) finish([full(e)]);
    else { setName(e.name); setTimeout(accept, 0); }
  };

  // The list's keys: arrows move (Shift: select a range), Enter opens,
  // Backspace goes up, typing searches.
  const listKeys = (e: React.KeyboardEvent) => {
    const i = sel.length ? shown.findIndex((x) => x.path === sel[sel.length - 1]) : -1;
    const move = (to: number) => {
      e.preventDefault();
      const t = shown[Math.max(0, Math.min(shown.length - 1, to))];
      if (!t) return;
      if (e.shiftKey && d.multiple && sel.length) {
        const a = shown.findIndex((x) => x.path === sel[0]), b = shown.indexOf(t);
        setSel([...shown.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.path).filter((p) => p !== t.path), t.path]);
      } else setSel([t.path]);
      if (save && !t.dir && !pickDir) setName(t.name);
    };
    if (e.key === 'ArrowDown') move(i + 1);
    else if (e.key === 'ArrowUp') move(i < 0 ? 0 : i - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(shown.length - 1);
    else if (e.key === 'PageDown') move(i + 10);
    else if (e.key === 'PageUp') move(i - 10);
    else if (e.key === 'Enter' && i >= 0 && sel.length === 1) { e.preventDefault(); open(shown[i]); }
    else if (e.key === 'Backspace') { e.preventDefault(); go(parentOf(dir)); }
    else if (e.key === '/' || e.key === '~') { e.preventDefault(); pathRef.current?.focus(); setPath(e.key === '~' ? '~/' : '/'); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && e.key !== ' ') searchRef.current?.focus();
  };

  const newFolder = async () => {
    const n = (await ask('New folder', '', 'Create'))?.trim();
    if (!n) return;
    const r = await s.rpc<{ error?: string }>({ t: 'fs_mkdir', path: join(dir, n) });
    if (r.error) toasts.show(r.error, 4000);
    else go(join(dir, n));
  };

  const uploadFiles = async (files: FileList) => {
    setBusy(true);
    const paths: string[] = [];
    try {
      for (const f of files) {
        const r = await fetch('/api/upload', {
          method: 'POST', body: f,
          headers: { 'X-WebDE': '1', 'X-Dir': encodeURIComponent(dir), 'X-Name': encodeURIComponent(f.name) },
        });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || r.statusText);
        paths.push(j.path);
      }
      finish(paths);
    } catch (e: any) {
      toasts.show(`Couldn’t upload the files: ${e.message || e}`, 5000, 'critical');
      load(dir);
    } finally {
      setBusy(false);
    }
  };

  const here = dir === '/' ? '/' : dir.slice(dir.lastIndexOf('/') + 1);
  const title = d.title || (pickDir ? 'Choose a folder' : save ? 'Save' : d.multiple ? 'Open files' : 'Open');
  const acceptLabel = (d.accept || (pickDir ? 'Select' : save ? 'Save' : 'Open')).replace(/_/g, '');
  const canAccept = pickDir || (save ? !!name.trim() : sel.length > 0);
  const empty = searching
    ? (found ? `No results for “${query.trim()}” in ${here} or below` : null)
    : (pickDir ? 'This folder contains no other folders' : 'This folder is empty');

  return (
    <div className="k-dialog file-dialog" data-overlay role="dialog" aria-modal={!onDrag || undefined} aria-label={title} tabIndex={-1} onKeyDown={(e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) { e.stopPropagation(); finish(null); }
      else if (e.key === 'Enter' && !e.defaultPrevented && (e.target as HTMLElement).tagName === 'INPUT' && e.target !== searchRef.current && e.target !== pathRef.current) { e.preventDefault(); accept(); }
    }}>
      <header className="fd-head" onMouseDown={(e) => { if (onDrag) e.preventDefault(); /* the keyboard stays where it is */ }}
        onPointerDown={(e) => { if (onDrag && e.button === 0 && !(e.target as Element).closest('button')) onDrag(e); }}>
        <h2>{title}</h2>
        <span className="k-weak">{d.app}</span>
        <span className="spacer" />
        <IconButton icon={X} size="sm" label="Cancel" onClick={() => finish(null)} />
      </header>
      <Toolbar className="fd-bar" label="Folder"
        start={<>
        <IconButton icon={ArrowUp} size="sm" label="Up a folder (Backspace)" onClick={() => go(parentOf(dir))} disabled={dir === '/'} />
        <PathField ref={pathRef} className="fd-path" value={path} onChange={setPath} home={d.home} label="Folder path"
          list={(f) => s.rpc<{ entries: { name: string; dir: boolean }[]; error?: string }>({ t: 'fs_list', path: abs(f), hidden: true })
            .then((r) => (r.entries || []).filter((e) => e.dir))}
          onOpen={(p) => { setPath(typed(abs(p))); go(abs(p)); listRef.current?.focus({ preventScroll: true }); }}
          onEscape={path !== typed(dir) ? () => setPath(typed(dir)) : undefined} />
        {(save || pickDir) && <IconButton icon={FolderPlus} size="sm" label="New folder" onClick={newFolder} />}
        <IconButton icon={hidden ? Eye : EyeOff} size="sm" label={hidden ? 'Hide hidden files' : 'Show hidden files'} active={hidden} onClick={() => setHidden(!hidden)} />
        </>}
        end={
        <SearchField ref={searchRef} className="fd-search" placeholder={`Search ${here}`} value={query} onChange={setQuery}
          onKeyDown={(e) => { if (e.key === 'ArrowDown' || (e.key === 'Enter' && shown.length)) { e.preventDefault(); listRef.current?.focus(); if (!sel.length && shown[0]) setSel([shown[0].path]); } }} />
        } />
      <SidebarLayout className="fd-main" divided={false}
        sidebar={<NavList className="fd-places" label="Places" value={searching ? '' : dir} onChange={go}
          items={places.map((p) => ({ id: p.path, label: p.name, icon: PLACE_ICONS[p.icon] ?? Folder, title: p.path }))} />}>
        <div ref={listRef} className="fd-list" tabIndex={0} data-autofocus={!save || pickDir || undefined} role="listbox" aria-multiselectable={d.multiple || undefined}
          aria-label={searching ? 'Search results' : here} onKeyDown={listKeys}>
          <div className="fd-cols" aria-hidden><span />
            <span>{searching ? `Found in ${here} and below` : 'Name'}</span><span>Size</span><span>Modified</span>
          </div>
          {error && !searching && <EmptyState icon={TriangleAlert} tone="critical" title="Couldn’t open this folder">{error}</EmptyState>}
          {((!searching && !entries && !error) || (searching && !found)) && <div className="fd-empty k-weak">{searching ? 'Searching…' : 'Loading…'}</div>}
          {empty && !shown.length && (searching ? found : entries && !error) && <EmptyState icon={searching ? SearchX : FolderOpen} title={empty} />}
          {shown.map((e) => {
            const where = e.path.includes('/') ? e.path.slice(0, e.path.lastIndexOf('/')) : '';
            return (
              <button key={e.path} type="button" tabIndex={-1} role="option" aria-selected={sel.includes(e.path)}
                className={cls('fd-entry', sel.includes(e.path) && 'selected', e.dir && 'dir')}
                onClick={(ev) => click(e, ev)} onDoubleClick={() => open(e)}>
                <Icon icon={KIND_ICONS[kindOf(e)]} size={18} className={cls('fd-kind', `fd-${kindOf(e)}`)} />
                <span className="fd-name">
                  <span><Highlight text={e.name} query={searching ? query : ''} /></span>
                  {where && <small className="k-weak">in {where}</small>}
                </span>
                <span className="fd-size k-weak">{e.dir ? '' : size(e.size)}</span>
                <span className="fd-time k-weak">{when(e.mtime)}</span>
              </button>
            );
          })}
          {searching && found && !found.complete && <div className="fd-more k-weak">Only the closest matches are shown. Type more to narrow the results.</div>}
        </div>
      </SidebarLayout>
      {d.mode === 'save_files' && d.files && <p className="k-weak fd-note">{d.files.join(', ')} will be saved in the folder you choose.</p>}
      {save && !pickDir && (
        <label className="fd-row fd-name-row"><span>Name</span>
          <TextField ref={nameRef} data-autofocus value={name} onChange={setName} aria-label="File name" />
        </label>
      )}
      {(d.filters.length > 1 || d.choices.length > 0) && (
        <div className="fd-row wrap">
          {d.filters.length > 1 && (
            <Select size="sm" label="File types" value={String(filter)} options={d.filters.map((f, i) => [String(i), f.name] as const)} onChange={(v) => setFilter(Number(v))} />
          )}
          {d.choices.map((c) => c.options.length ? (
            <label key={c.id} className="fd-choice"><span>{c.label}</span>
              <Select size="sm" label={c.label} value={choices[c.id]} options={c.options} onChange={(v) => setChoices({ ...choices, [c.id]: v })} />
            </label>
          ) : (
            <label key={c.id} className="fd-choice">
              <Toggle value={choices[c.id] === 'true'} label={c.label} onChange={(on) => setChoices({ ...choices, [c.id]: on ? 'true' : 'false' })} /><span>{c.label}</span>
            </label>
          ))}
        </div>
      )}
      <footer className="k-dialog-actions fd-actions">
        {!save && !pickDir && <>
          <input ref={upload} type="file" hidden multiple={d.multiple} onChange={(e) => { if (e.target.files?.length) uploadFiles(e.target.files); }} />
          <Button variant="plain" icon={Upload} disabled={busy} title={`Uploads files from this device to ${dir} and opens them`} onClick={() => upload.current?.click()}>
            {busy ? 'Uploading…' : 'From this device…'}
          </Button>
        </>}
        <span className="spacer" />
        <Button onClick={() => finish(null)}>Cancel</Button>
        <Button variant="primary" disabled={!canAccept || busy} onClick={accept}>{acceptLabel}</Button>
      </footer>
    </div>
  );
}
