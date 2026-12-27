// The editor for a shader, opened from Settings → Appearance → Wallpaper: the
// code of one, what's wrong with it, what it draws with (other files,
// pictures), how it looks, and how heavy it is on this device. A window, so
// that code can be copied over from others. Loaded when it's first opened.

import { useEffect, useRef, useState } from 'react';
import { FileUp } from 'lucide-react';
import { api, type Session, type Win } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, CodeField, Dialog, Select, Slider, TextField, type CodeFieldHandle } from '@webde/kit';
import { ownFile, ownShader, shaderOf, type SavedWallpaper } from '../../shell/wallpapers';
import { baseName, beside, channelIn, CHANNELS, channelsUsed, folderOf, isPicture, named, places, withChannel } from '../saver/files';
import { colours, hasMain, type Problem } from '../saver/glsl';
import { hopeless, restSize, weight } from '../saver/motion';
import { animationPrefs, reducedMotion } from '../saver/prefs';
import { Painter, PICTURE_TIME, ShaderMistake } from '../saver/shaders';
import { readPicture, sources, sourceText, type Picture } from '../saver/sources';
import { setShell } from './controls';
import { comesOfIt, frameTime, heaviness } from './speed';
import './shader.css';

/** What's being written, among the sources (no file can be called this).
 * Each change has its own: the last one may still be in its speed test. */
let drafts = 0;
const newDraft = (folder: string) => `${folder}.draft${++drafts}`;
const ID = 'file/';
/** Compiled this long after the last change, in ms. */
const TYPING = 400;
/** Frames come at most this often, in ms. */
const FRAME = 31;
/** The slider goes this far, in seconds. */
const LAST_MOMENT = 60;
const WIDTH = 640, HEIGHT = 360;
const NO_CODE = 'Paste a shader that has a main function, or a mainImage function as used on shadertoy.com. If someone else wrote it, their licence still applies.';
/** The server takes this much at once, in bytes; bigger pictures are made
 * smaller, with this as their longest side. */
const MAX_UPLOAD = 4_000_000, SMALLER = 2048;
/** A new pass, to be filled in. */
const NEW_PASS = 'void mainImage(out vec4 fragColor, in vec2 fragCoord) {\n  fragColor = vec4(0.0);\n}\n';

/** All its files. The shader's own text is `code`; the others are by where
 * they are. */
interface Files { code: string; parts: Record<string, string>; pictures: Record<string, Picture> }
const NONE: Files = { code: '', parts: {}, pictures: {} };

async function smaller(blob: Blob): Promise<Blob> {
  if (blob.size <= MAX_UPLOAD) return blob;
  const image = await createImageBitmap(blob), k = Math.min(1, SMALLER / Math.max(image.width, image.height));
  const canvas = new OffscreenCanvas(Math.round(image.width * k), Math.round(image.height * k));
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
}

/** As a file's name on the server, and between quotes in the code. */
const cleanName = (name: string) => name.replace(/[\\/"<>\p{Cc}]/gu, ' ').replace(/^[.\s]+/, '').trim();

/** A name nothing has yet: "noise 2.png" if there's a noise.png. */
async function freeName(file: string, taken: (file: string) => Promise<boolean> | boolean): Promise<string> {
  const dot = file.lastIndexOf('.');
  for (let n = 1; ; n++) {
    const name = n === 1 ? file : `${file.slice(0, dot)} ${n}${file.slice(dot)}`;
    if (!await taken(name)) return name;
  }
}

/** Use a new one, or give one that's there its name. */
const keep = (w: SavedWallpaper, isNew: boolean) => setShell(({ theme }) => {
  if (theme.wallpapers.some((x) => x.value === w.value)) theme.wallpapers = theme.wallpapers.map((x) => (x.value === w.value ? { ...x, ...w } : x));
  else theme.wallpapers = [...theme.wallpapers, w];
  if (isNew) theme.wallpaper = w.value;
});

/** The window's `edit`: one that's saved; without: a new one. */
export default function ShaderEditor({ s, w }: { s: Session; w: Win }) {
  const edit = w.web!.props?.edit as SavedWallpaper | undefined;
  const [name, setName] = useState(edit?.name ?? '');
  const [files, setFiles] = useState(NONE);
  /** The one in the editor; '': the shader itself. */
  const [shown, setShown] = useState('');
  const [rest, setRest] = useState<number | undefined>();
  const [problem, setProblem] = useState<Problem | null>(null);
  /** What was last found to work, and what it's called among the sources. */
  const [works, setWorks] = useState<{ files: Files; draft: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [playing, setPlaying] = useState(!reducedMotion());
  const [saving, setSaving] = useState(false);
  useEmitter(animationPrefs);
  const field = useRef<CodeFieldHandle>(null), input = useRef<HTMLInputElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const painter = useRef<Painter | null>(null), clock = useRef(PICTURE_TIME);

  useEffect(() => () => { painter.current?.free(); painter.current = null; }, []);

  const id = edit && shaderOf(edit.value);
  const folder = id ? folderOf(ownFile(id)!) : '', main = id ? baseName(ownFile(id)!) : '';
  /** As they're on the server: what differs is saved. */
  const saved = useRef(NONE), savedRest = useRef<number | undefined>(undefined);
  /** What it draws with that's on the server but not its own (a library): not
   * to be changed here. By where it is; null: it isn't there. */
  const shared = useRef(new Map<string, string | Picture | null>());
  /** A new one that was added, though not all of its files. */
  const made = useRef<string | null>(null);
  const isOwn = (file: string) => file.startsWith(folder);
  /** The channel that a picture is being chosen for. */
  const choosing = useRef<number | null>(null);
  const line = useRef<number | null>(null);
  useEffect(() => { if (line.current) field.current?.showLine(line.current); line.current = null; });
  useEffect(() => {
    if (!id) return;
    sources.load(id).then(() => {
      const s = sources.get(id)!;
      const of = <T,>(all: Record<string, T> = {}) => Object.fromEntries(Object.entries(all).filter(([file, v]) => {
        if (!isOwn(file)) shared.current.set(file, v as string | Picture);
        return isOwn(file);
      }));
      setFiles(saved.current = { code: s.code, parts: of(s.parts), pictures: of(s.pictures) });
      setRest(savedRest.current = s.rest);
      if (s.rest !== undefined) { clock.current = s.rest; setPlaying(false); }
    }, (e) => setProblem({ text: `Couldn’t read the shader: ${e.message || e}` }));
  }, [id]);

  /** Look for something it needs on the server (once). Whether it's there. */
  const fetchShared = async (file: string): Promise<boolean> => {
    const known = shared.current.get(file);
    if (known !== undefined) return known !== null;
    shared.current.set(file, null);
    if (!/\.(?:glsl|frag|fs|h|png|jpe?g|webp)$/i.test(file)) return false;
    try {
      if (isPicture(file)) shared.current.set(file, await readPicture(await api.shaderPicture(file)));
      else {
        const { code, parts } = await api.shader(file);
        for (const [f, c] of Object.entries({ [file]: code, ...parts })) shared.current.set(f, c);
      }
      return true;
    } catch { return false; }
  };
  /** Put a draft among the sources, with what it needs from the server. Its
   * first problem with files, if any. */
  const putDraft = async (f: Files): Promise<string> => {
    const draft = newDraft(folder), all = () => {
      const parts = { ...f.parts }, pictures = { ...f.pictures };
      for (const [file, v] of shared.current) {
        if (typeof v === 'string') parts[file] ??= v;
        else if (v) pictures[file] ??= v;
      }
      return { code: f.code, parts, pictures };
    };
    for (;;) {
      sources.put(ID + draft, all());
      const missing = sources.plan(ID + draft)!.passes.map((p) => p.whole.missing).find((m) => m);
      if (!missing) return draft;
      let found = false;
      for (const place of missing.places) if (await fetchShared(place)) { found = true; break; }
      if (!found) return draft;
    }
  };

  // Compile it, and once it works, test how fast it is.
  useEffect(() => {
    if (!files.code.trim()) { if (!id) setProblem(null); setWorks(null); return; }
    let here = true;
    const t = setTimeout(async () => {
      const fail = (p: Problem) => { if (here) { setWorks(null); setProblem(p); } };
      try {
        const file = await putDraft(files), draft = ID + file;
        if (!here) return;
        painter.current ??= new Painter(document.createElement('canvas'));
        try { painter.current.prepare(draft); } catch (e) {
          if (!(e instanceof ShaderMistake)) throw e;
          fail({ ...e.problem, file: e.problem.file === file ? '' : e.problem.file });
          return;
        }
        if (animationPrefs.speed(draft) === undefined) {
          setTesting(true);
          await animationPrefs.measure(draft);
        }
        if (here) { setProblem(null); setWorks({ files, draft }); }
      } catch (e: any) {
        painter.current?.free(); // (its graphics may be gone)
        painter.current = null;
        fail({ text: `This shader can’t be used here: ${e.message || e}` });
      } finally {
        if (here) setTesting(false);
      }
    }, TYPING);
    return () => { here = false; clearTimeout(t); setTesting(false); };
  }, [files, id]);

  const ok = works?.files === files && !problem;
  const ms = ok ? animationPrefs.speed(works.draft) : undefined;
  const moves = ms !== undefined && !hopeless(ms);
  const draw = () => {
    if (!painter.current || !canvas.current || !works || ms === undefined) return;
    const k = restSize(ms), w = Math.ceil(WIDTH * k), h = Math.ceil(HEIGHT * k);
    try { painter.current.draw(works.draft, clock.current, w, h); } catch { return; }
    canvas.current.getContext('2d')!.drawImage(painter.current.canvas, 0, 0, WIDTH, HEIGHT);
  };
  /** At a moment: one that grows has to run up to it. Only the last asked for. */
  const asked = useRef(0);
  const drawAt = () => {
    const n = ++asked.current;
    if (!works || !sources.grows(works.draft) || !painter.current || ms === undefined) { draw(); return; }
    const k = restSize(ms);
    painter.current.runUp(works.draft, clock.current, Math.ceil(WIDTH * k), Math.ceil(HEIGHT * k), () => n === asked.current).then(() => { if (n === asked.current) draw(); }, () => {});
  };
  useEffect(() => () => { asked.current++; }, [works, playing]);
  useEffect(() => {
    if (ms === undefined) return;
    if (!playing || !moves || w.minimized) { drawAt(); return; }
    let frame = 0, at = performance.now();
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (now - at < FRAME) return;
      clock.current += Math.min(0.1, (now - at) / 1000);
      at = now;
      draw();
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [ok, works, playing, moves, w.minimized]);

  // Closed by any way there is, it asks first when there's something to lose.
  const [asking, setAsking] = useState(false);
  const done = useRef(false);
  const unsaved = files !== saved.current || (!!edit && (name !== edit.name || rest !== savedRest.current));
  useEffect(() => {
    w.mayClose = () => {
      if (!unsaved || done.current) return true;
      setAsking(true);
      return false;
    };
    const leave = (e: BeforeUnloadEvent) => { if (unsaved && !done.current) e.preventDefault(); };
    window.addEventListener('beforeunload', leave);
    return () => { w.mayClose = undefined; window.removeEventListener('beforeunload', leave); };
  }, [w, unsaved]);
  const close = () => { done.current = true; s.close(w); };

  const moment = (t: number) => { setPlaying(false); setRest(t); clock.current = t; drawAt(); };

  const text = shown ? files.parts[shown] ?? '' : files.code;
  const setText = (file: string, code: string) => setFiles((f) => (file ? { ...f, parts: { ...f.parts, [file]: code } } : { ...f, code }));
  const showLine = (file: string, at: number) => {
    if (file === shown) field.current?.showLine(at);
    else { line.current = at; setShown(file); }
  };
  const taken = (file: string) => file === folder + main || file in files.parts || file in files.pictures || (!!id && fetchShared(file));

  /** What iChannel `n` of the file that's shown reads. */
  const reads = (n: number): string => {
    const value = channelIn(text, n);
    if (value === undefined || value === 'self') return value ?? '';
    return places(folder + main, shown || folder + main, value).find((p) => p in files.parts || p in files.pictures || p === folder + main || shared.current.get(p)) ?? value;
  };
  const connect = (n: number, file: string) => setText(shown, withChannel(text, n, file === '' ? null : file === 'self' ? file : isOwn(file) ? file.slice(folder.length) : file));
  const addPass = async (n: number) => {
    const letter = [...'ABCDEFGH'].find((l) => !(`${folder}buffer${l}.glsl` in files.parts)) ?? 'I', file = await freeName(`${folder}buffer${letter}.glsl`, taken);
    connect(n, file);
    setText(file, NEW_PASS);
    setShown(file);
  };
  const addPicture = async (n: number, f: File) => {
    try {
      const picture = await readPicture(await smaller(f)), name = cleanName(f.name), file = await freeName(folder + (isPicture(name) ? name : `${name}.png`), taken);
      setFiles((all) => ({ ...all, pictures: { ...all.pictures, [file]: picture } }));
      connect(n, file);
    } catch { setProblem({ text: `${f.name} isn’t a picture that this browser can show.` }); }
  };

  /** Files chosen: a shader with those it's made of, or more for this one. */
  const open = async (chosen: File[]) => {
    const n = choosing.current;
    choosing.current = null;
    if (!chosen.length) return;
    if (n !== null) { addPicture(n, chosen[0]); return; }
    try {
      const texts = await Promise.all(chosen.filter((f) => !isPicture(f.name)).map(async (f) => ({ name: cleanName(f.name), text: await f.text() })));
      // Where the others say they are: "noise.glsl" may be wanted as "lib/noise.glsl".
      const wanted = [files.code, ...texts.map((t) => t.text)].flatMap(named);
      const at = (name: string) => folder + beside('', wanted.find((w) => baseName(w) === name) ?? name);
      // The shader itself: the one with a main function that no other one names.
      const names = new Set(wanted.map(baseName)), whole = texts.filter((t) => hasMain(t.text));
      let mains = whole.filter((t) => !names.has(t.name));
      if (mains.length > 1) mains = mains.filter((t) => /image|main/i.test(t.name));
      if (whole.length > 1 && mains.length !== 1) {
        setProblem({ text: `Several of these files are complete shaders (${whole.map((t) => t.name).join(', ')}). Rename the main one to “image”, or open the files one at a time.` });
        return;
      }
      const first = mains[0] ?? (!files.code.trim() ? texts[0] : undefined), next: Files = first ? { code: first.text, parts: {}, pictures: {} } : { ...files, parts: { ...files.parts }, pictures: { ...files.pictures } };
      for (const t of texts) if (t !== first) next.parts[at(t.name)] = t.text;
      for (const f of chosen) if (isPicture(f.name)) next.pictures[at(cleanName(f.name))] = await readPicture(await smaller(f));
      // Shadertoy's "Common" goes before every pass without anyone saying so.
      const common = Object.keys(next.parts).find((p) => /common/i.test(baseName(p)) && !names.has(baseName(p)));
      if (common && first) {
        const line = `#include "${common.slice(folder.length)}"\n`;
        next.code = line + next.code;
        for (const p of Object.keys(next.parts)) if (hasMain(next.parts[p])) next.parts[p] = line + next.parts[p];
      }
      setFiles(next);
      setShown('');
      if (!name && first) setName(first.name.replace(/\.\w+$/, '').replace(/[-_]+/g, ' '));
    } catch (e: any) { setProblem({ text: `Couldn’t open the files: ${e.message || e}` }); }
  };

  const save = async () => {
    if (!ok || !works || saving) return;
    setSaving(true);
    const code = sourceText({ code: files.code, rest }), called = name.trim() || 'My shader';
    // Only what it uses.
    const { passes } = sources.plan(works.draft)!, used = new Set(passes.flatMap((p) => [...p.whole.files, ...p.whole.channels.map((c) => c?.file)]));
    const parts = Object.fromEntries(Object.entries(files.parts).filter(([f, t]) => used.has(f) && saved.current.parts[f] !== t));
    const pictures = Object.entries(files.pictures).filter(([f, p]) => used.has(f) && saved.current.pictures[f] !== p);
    try {
      let at = id ? ownFile(id)! : made.current;
      if (at) await api.saveShader(at, code, Object.fromEntries(Object.entries(parts).map(([f, t]) => [id ? f : folderOf(at!) + f, t])));
      else at = made.current = await api.addShader(called, code, parts, pictures.length > 0);
      for (const [f, p] of pictures) await api.saveShaderPicture(id ? f : folderOf(at) + f, p.blob);
      const value = ownShader(at);
      await sources.load(shaderOf(value)!, true);
      keep({ name: called, value }, !id);
      close();
    } catch (e: any) {
      setProblem({ text: `Couldn’t save the shader: ${e.message || e}` });
      setSaving(false);
    }
  };

  const others = Object.keys(files.parts).sort(), channels = CHANNELS.filter((n) => channelsUsed(text).includes(n) || channelIn(text, n) !== undefined);
  const short = (file: string) => (isOwn(file) ? file.slice(folder.length) : file);
  const inputs = (n: number): [string, string][] => {
    const now = reads(n), known = [
      ...others.filter((f) => f !== shown && hasMain(files.parts[f])), ...Object.keys(files.pictures).sort(),
    ].map((f): [string, string] => [f, short(f)]);
    return [['', 'None'], ...known, ...(now && now !== 'self' && !known.some(([f]) => f === now) ? [[now, short(now)] as [string, string]] : []),
      ['self', 'The previous frame'], ['+picture', 'A picture…'], ['+pass', 'A new pass…']];
  };
  // A missing file that could be one of its own.
  const missing = problem && 'places' in problem ? (problem.places as string[]).find((p) => isOwn(p) && /\.(?:glsl|frag|fs|h)$/i.test(p)) : undefined;

  return (
    <div className="shader-editor">
      <div className="shader-columns">
        <div className="shader-column">
          <label className="shader-label">Name<TextField value={name} maxLength={40} onChange={setName} /></label>
          <div className="shader-label shader-code">
            <span aria-hidden>Code</span>
            {others.length > 0 && <Select value={shown} label="File" options={[['', 'Main shader'], ...others.map((f): [string, string] => [f, short(f)])]} onChange={setShown} />}
            <CodeField key={shown} ref={field} autoFocus label="Code" describedBy="shader-says" value={text} colours={colours}
              errorLine={(problem?.file ?? '') === shown ? problem?.line : undefined} invalid={!!problem} onChange={(code) => setText(shown, code)} />
          </div>
          <p id="shader-says" role="status" className={cls('shader-says', problem ? 'k-error' : 'k-weak')}>
            {problem ? <>
              {problem.line !== undefined && <>{!problem.file || problem.file in files.parts
                ? <button type="button" className="shader-line" onClick={() => showLine(problem.file ?? '', problem.line!)}>{problem.file && `${short(problem.file)}, line`}{!problem.file && 'Line'} {problem.line}</button>
                : `${problem.file}, line ${problem.line}`}: </>}
              {problem.text}
              {missing && <> Open that file too, or <button type="button" className="shader-line" onClick={() => { setText(missing, ''); setShown(missing); }}>create it here</button>.</>}
            </> : !files.code.trim() ? (id ? '' : NO_CODE) : testing ? 'Testing…' : ok ? 'The shader works.' : ''}
          </p>
        </div>
        <div className="shader-column">
          <div className={cls('shader-view', !ok && 'old')}>
            <canvas ref={canvas} width={WIDTH} height={HEIGHT} role="img" aria-label="Preview" />
            {ok && moves && <button type="button" onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</button>}
          </div>
          {channels.length > 0 && (
            <div className="shader-label" role="group" aria-label="Inputs">
              <span aria-hidden>Inputs</span>
              {channels.map((n) => (
                <label key={n} className="shader-input"><code>iChannel{n}</code>
                  <Select value={reads(n)} label={`iChannel${n}`} options={inputs(n)} onChange={(v) => {
                    if (v === '+pass') addPass(n);
                    else if (v === '+picture') { choosing.current = n; input.current?.click(); }
                    else connect(n, v);
                  }} />
                </label>
              ))}
            </div>
          )}
          <div className="shader-label">
            Performance on this device
            <span role="status" className={cls('shader-speed', 'k-weak')}>
              {ms === undefined ? (testing ? 'Testing…' : 'Shown when the shader works.') : `${sentence(heaviness(ms))}: ${frameTime(ms)}.${weight(ms) === 'heavy' || animationPrefs.animate === 'off' ? ` ${comesOfIt(ms, animationPrefs.animate)}` : ''}`}
            </span>
          </div>
          <div className="shader-label">
            <span aria-hidden>Still picture</span>
            <Select value={rest === undefined ? 'stop' : 'at'} label="Still picture" options={[['stop', 'Wherever the animation stops'], ['at', 'A moment you choose']]}
              onChange={(v) => { if (v === 'at') moment(Math.min(LAST_MOMENT, Math.round(clock.current * 10) / 10)); else { setRest(undefined); setPlaying(!reducedMotion()); } }} />
            {rest !== undefined && <>
              <Slider value={rest} min={0} max={LAST_MOMENT} step={0.1} label="Moment shown as the still picture" format={(v) => `${v.toFixed(1)} s`} onChange={moment} />
              <span className="shader-speed k-weak">The animation slows down and fades to this picture when it stops.</span>
            </>}
          </div>
        </div>
      </div>
      <footer className="shader-foot">
        <Button icon={FileUp} variant="plain" onClick={() => { choosing.current = null; input.current?.click(); }}>Open files…</Button>
        <input ref={input} type="file" multiple accept=".glsl,.frag,.fs,.h,.txt,.png,.jpg,.jpeg,.webp" hidden onChange={(e) => { open([...e.target.files ?? []]); e.target.value = ''; }} />
        <Button onClick={() => s.close(w)}>Cancel</Button>
        <Button variant="primary" disabled={!ok || saving} onClick={save}>{edit ? 'Save' : 'Add'}</Button>
      </footer>
      {asking && (
        <Dialog title={edit ? 'Discard your changes?' : 'Discard this shader?'} size="sm" onClose={() => setAsking(false)} actions={<>
          <Button onClick={() => setAsking(false)}>Keep editing</Button>
          <Button variant="danger" onClick={close}>Discard</Button>
        </>}>
          <p className="k-weak">{edit ? 'Your changes haven’t been saved.' : 'The shader hasn’t been added yet.'}</p>
        </Dialog>
      )}
    </div>
  );
}

const sentence = (s: string) => s[0].toUpperCase() + s.slice(1);
