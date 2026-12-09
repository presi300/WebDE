// File dialogs apps ask for (the FileChooser portal): open, save, or pick a
// folder, among the session's files. "Upload from this device" puts files
// from the browser's machine in the folder shown and picks them.

import { useEffect, useMemo, useRef, useState } from 'react';
import { type FileDialogReq, type Session, toasts } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { ask, confirmDialog } from './ui';

interface Entry { name: string; dir: boolean; size: number; mtime: number }
interface Place { name: string; path: string; icon: string; bookmark?: boolean }

export function FileDialogs({ s }: { s: Session }) {
  useEmitter(s);
  const d = s.fileDialogs[0];
  return d ? <FileDialog key={d.id} s={s} d={d} /> : null;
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

/** Simple drawn icons (icon themes name these inconsistently). */
function FileIcon({ kind, size = 20 }: { kind: string; size?: number }) {
  if (kind === 'folder' || kind.startsWith('folder') || kind === 'user-home' || kind === 'user-desktop' || kind === 'drive-harddisk') {
    const glyph: Record<string, string> = { 'user-home': '⌂', 'user-desktop': '▭', 'folder-download': '↓', 'folder-documents': '≡', 'folder-music': '♪', 'folder-pictures': '▣', 'folder-videos': '▶', 'drive-harddisk': '◉' };
    return (
      <svg className="fd-icon" viewBox="0 0 24 24" width={size} height={size}>
        <path d="M2 6.5A2.5 2.5 0 0 1 4.5 4h4.6l2 2h8.4A2.5 2.5 0 0 1 22 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17.5z" fill="var(--accent)" opacity=".85" />
        {glyph[kind] && <text x="12" y="17" textAnchor="middle" fontSize="9" fill="#fff" fontWeight="700">{glyph[kind]}</text>}
      </svg>
    );
  }
  const color: Record<string, string> = { 'image-x-generic': '#4fb37c', 'audio-x-generic': '#d58a3a', 'video-x-generic': '#c8556a', 'application-pdf': '#d9534f', 'package-x-generic': '#a1887f' };
  return (
    <svg className="fd-icon" viewBox="0 0 24 24" width={size} height={size}>
      <path d="M6 2.5h8l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-17a1 1 0 0 1 1-1z" fill={color[kind] || 'var(--fg-muted)'} opacity=".9" />
      <path d="M14 2.5v5h5" fill="none" stroke="rgba(255,255,255,.55)" strokeWidth="1.2" />
    </svg>
  );
}

function iconFor(e: Entry) {
  if (e.dir) return 'folder';
  const ext = e.name.slice(e.name.lastIndexOf('.') + 1).toLowerCase();
  for (const [m, list] of Object.entries(MIME_EXT)) {
    if (list.includes(ext)) {
      if (m === 'application/pdf') return 'application-pdf';
      if (m.startsWith('image')) return 'image-x-generic';
      if (m.startsWith('audio')) return 'audio-x-generic';
      if (m.startsWith('video')) return 'video-x-generic';
      if (m === 'application/zip') return 'package-x-generic';
    }
  }
  if (['zip', 'tar', 'gz', 'xz', 'zst', '7z', 'rar', 'bz2'].includes(ext)) return 'package-x-generic';
  return 'text-x-generic';
}

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(0)} KB` : n < 1 << 30 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${(n / (1 << 30)).toFixed(1)} GB`);
const when = (t: number) => {
  const d = new Date(t * 1000), now = new Date();
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString();
};

function FileDialog({ s, d }: { s: Session; d: FileDialogReq }) {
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
  const [typedPath, setTypedPath] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>(() => Object.fromEntries(d.choices.map((c) => [c.id, c.default])));
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);

  const load = (path: string) => {
    setEntries(null);
    setError('');
    s.rpc<{ path: string; entries: Entry[]; error?: string }>({ t: 'fs_list', path, hidden }).then((r) => {
      if (r.error) { setError(r.error); setEntries([]); return; }
      setEntries(r.entries);
    }, (e) => setError(String(e.message || e)));
  };
  useEffect(() => { load(dir); setSel([]); }, [dir, hidden]);
  useEffect(() => { s.rpc<{ places: Place[] }>({ t: 'fs_places' }).then((r) => setPlaces(r.places), () => {}); }, []);
  // Saving: the name is selected but for its extension, ready to type over.
  useEffect(() => {
    if (!save || pickDir) return;
    const el = nameRef.current;
    if (!el) return;
    el.focus();
    const dot = name.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : name.length);
  }, []);

  const test = useMemo(() => matcher(d.filters[filter]), [d.filters, filter]);
  const shown = useMemo(() => (entries || [])
    .filter((e) => e.dir || (!pickDir && (!test || test(e.name))))
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) : a.dir ? -1 : 1)), [entries, test, pickDir]);

  const finish = (paths: string[] | null) => s.fileDialogDone(d.id, paths, choices, d.filters.length ? filter : null);

  const accept = async () => {
    if (pickDir) {
      const folder = sel.length === 1 && shown.find((e) => e.name === sel[0] && e.dir) ? join(dir, sel[0]) : dir;
      if (d.mode === 'save_files') {
        const clash = (d.files || []).filter((f) => entries?.some((e) => e.name === f));
        if (clash.length && folder === dir && !(await confirmDialog('Replace files?', `${clash.join(', ')} already exist${clash.length === 1 ? 's' : ''} in this folder.`, 'Replace', true))) return;
        finish((d.files || []).map((f) => join(folder, f)));
      } else finish([folder]);
      return;
    }
    if (save) {
      const n = name.trim();
      if (!n) { nameRef.current?.focus(); return; }
      if (n.includes('/')) { toasts.show('a name can’t contain “/”'); return; }
      const existing = entries?.find((e) => e.name === n);
      if (existing?.dir) { setDir(join(dir, n)); return; }
      if (existing && !(await confirmDialog(`Replace “${n}”?`, 'A file with this name already exists in this folder.', 'Replace', true))) return;
      finish([join(dir, n)]);
      return;
    }
    const files = sel.filter((n) => shown.some((e) => e.name === n && !e.dir));
    if (sel.length === 1 && shown.find((e) => e.name === sel[0])?.dir) { setDir(join(dir, sel[0])); return; }
    if (files.length) finish(files.map((n) => join(dir, n)));
  };

  const click = (e: Entry, ev: React.MouseEvent) => {
    if (d.multiple && (ev.ctrlKey || ev.metaKey)) setSel((x) => (x.includes(e.name) ? x.filter((n) => n !== e.name) : [...x, e.name]));
    else if (d.multiple && ev.shiftKey && sel.length) {
      const names = shown.map((x) => x.name);
      const a = names.indexOf(sel[sel.length - 1]), b = names.indexOf(e.name);
      setSel(names.slice(Math.min(a, b), Math.max(a, b) + 1));
    } else setSel([e.name]);
    if (save && !e.dir && !pickDir) setName(e.name);
  };
  const open = (e: Entry) => {
    if (e.dir) setDir(join(dir, e.name));
    else if (!save) finish([join(dir, e.name)]);
    else { setName(e.name); setTimeout(accept, 0); }
  };

  const newFolder = async () => {
    const n = (await ask('New folder', '', 'Create'))?.trim();
    if (!n) return;
    const r = await s.rpc<{ error?: string }>({ t: 'fs_mkdir', path: join(dir, n) });
    if (r.error) toasts.show(r.error, 4000);
    else setDir(join(dir, n));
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
      toasts.show(`upload failed: ${e.message || e}`, 5000);
      load(dir);
    } finally {
      setBusy(false);
    }
  };

  const crumbs = dir === '/' ? [''] : dir.split('/');
  const title = d.title || (pickDir ? 'Choose a folder' : save ? 'Save' : d.multiple ? 'Open files' : 'Open');
  const acceptLabel = (d.accept || (pickDir ? 'Select' : save ? 'Save' : 'Open')).replace(/_/g, '');
  const canAccept = pickDir || (save ? !!name.trim() : sel.length > 0);

  return (
    <div className="dialog-backdrop file-dialog-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) finish(null); }}>
      <div className="dialog panel file-dialog" onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); finish(null); }
        else if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'BUTTON' && typedPath === null) { e.preventDefault(); accept(); }
        else if (e.key === 'Backspace' && (e.target as HTMLElement).tagName !== 'INPUT') { e.preventDefault(); setDir(parentOf(dir)); }
      }}>
        <div className="fd-head">
          <h3>{title}</h3>
          <small className="muted">{d.app}</small>
        </div>
        <div className="fd-bar">
          <button title="Up" onClick={() => setDir(parentOf(dir))} disabled={dir === '/'}>↑</button>
          {typedPath === null ? (
            <div className="fd-crumbs" onDoubleClick={() => setTypedPath(dir)}>
              {crumbs.map((c, i) => {
                const path = i === 0 ? '/' : crumbs.slice(0, i + 1).join('/');
                return <button key={i} className="fd-crumb" onClick={() => setDir(path)}>{i === 0 ? '/' : c}</button>;
              })}
            </div>
          ) : (
            <input className="fd-path" autoFocus value={typedPath} spellCheck={false}
              onChange={(e) => setTypedPath(e.target.value)} onBlur={() => setTypedPath(null)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); const p = typedPath.trim().replace(/^~(?=\/|$)/, d.home); setTypedPath(null); if (p) setDir(p.length > 1 ? p.replace(/\/$/, '') : p); }
                else if (e.key === 'Escape') { e.stopPropagation(); setTypedPath(null); }
              }} />
          )}
          <button title="Type a path" onClick={() => setTypedPath(dir)}>✎</button>
          {(save || pickDir) && <button title="New folder" onClick={newFolder}>＋📁</button>}
          <label className="fd-hidden" title="Show hidden files"><input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /> Hidden</label>
        </div>
        <div className="fd-main">
          <nav className="fd-places">
            {places.map((p) => (
              <button key={p.path} className={p.path === dir ? 'active' : ''} onClick={() => setDir(p.path)} title={p.path}>
                <FileIcon kind={p.icon} size={18} /><span>{p.name}</span>
              </button>
            ))}
          </nav>
          <div className="fd-list" tabIndex={0} ref={(el) => { if (el && !save && !document.activeElement?.closest('.file-dialog')) el.focus({ preventScroll: true }); }}>
            {error && <div className="fd-empty error">{error}</div>}
            {!entries && !error && <div className="fd-empty muted">Loading…</div>}
            {entries && !error && !shown.length && <div className="fd-empty muted">{pickDir ? 'No folders here' : 'Nothing here'}</div>}
            {shown.map((e) => (
              <button key={e.name} className={`fd-entry${sel.includes(e.name) ? ' selected' : ''}`}
                onClick={(ev) => click(e, ev)} onDoubleClick={() => open(e)}>
                <FileIcon kind={iconFor(e)} />
                <span className="fd-name">{e.name}</span>
                <span className="fd-size muted">{e.dir ? '' : size(e.size)}</span>
                <span className="fd-time muted">{when(e.mtime)}</span>
              </button>
            ))}
          </div>
        </div>
        {d.mode === 'save_files' && d.files && <p className="muted small">Saves {d.files.join(', ')} in the folder chosen.</p>}
        {save && !pickDir && (
          <label className="fd-row">Name
            <input ref={nameRef} value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        {(d.filters.length > 1 || d.choices.length > 0) && (
          <div className="fd-row wrap">
            {d.filters.length > 1 && (
              <select value={filter} onChange={(e) => setFilter(Number(e.target.value))}>
                {d.filters.map((f, i) => <option key={i} value={i}>{f.name}</option>)}
              </select>
            )}
            {d.choices.map((c) => c.options.length ? (
              <label key={c.id}>{c.label}
                <select value={choices[c.id]} onChange={(e) => setChoices({ ...choices, [c.id]: e.target.value })}>
                  {c.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
            ) : (
              <label key={c.id}><input type="checkbox" checked={choices[c.id] === 'true'} onChange={(e) => setChoices({ ...choices, [c.id]: e.target.checked ? 'true' : 'false' })} /> {c.label}</label>
            ))}
          </div>
        )}
        <div className="dialog-buttons">
          {!save && !pickDir && <>
            <input ref={upload} type="file" hidden multiple={d.multiple} onChange={(e) => { if (e.target.files?.length) uploadFiles(e.target.files); }} />
            <button className="fd-upload" disabled={busy} title={`Copies files from this device into ${dir} and opens them`} onClick={() => upload.current?.click()}>
              {busy ? 'Uploading…' : 'Upload from this device…'}
            </button>
          </>}
          <span className="spacer" />
          <button onClick={() => finish(null)}>Cancel</button>
          <button className="primary" disabled={!canAccept || busy} onClick={accept}>{acceptLabel}</button>
        </div>
      </div>
    </div>
  );
}
