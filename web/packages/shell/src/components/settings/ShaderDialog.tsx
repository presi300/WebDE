// Settings → Appearance → Wallpaper → Add a shader…: the code of one, what's
// wrong with it, how it looks, and how heavy it is on this device. Loaded
// when it's first opened.

import { useEffect, useRef, useState } from 'react';
import { FileUp } from 'lucide-react';
import { api } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Button, cls, CodeField, Dialog, Select, Slider, TextField, type CodeFieldHandle } from '../../kit';
import { ownFile, ownShader, shaderOf, type SavedWallpaper } from '../../shell/wallpapers';
import { colours, firstMistake, refusal, type Problem } from '../saver/glsl';
import { hopeless, restSize, weight } from '../saver/motion';
import { animationPrefs, reducedMotion } from '../saver/prefs';
import { Painter, PICTURE_TIME, ShaderMistake } from '../saver/shaders';
import { sources, sourceText } from '../saver/sources';
import { comesOfIt, frameTime, heaviness } from './speed';

/** What's being written, among the sources (no file can be called this).
 * Each change has its own: the last one may still be in its speed test. */
let drafts = 0;
const newDraft = () => `file/.draft${++drafts}`;
/** Compiled this long after the last change, in ms. */
const TYPING = 400;
/** Frames come at most this often, in ms. */
const FRAME = 31;
/** The slider goes this far, in seconds. */
const LAST_MOMENT = 60;
const WIDTH = 640, HEIGHT = 360;
const NO_CODE = 'Paste a shader that has a mainImage function, as on shadertoy.com. Code from there keeps its author’s licence.';

/** `edit`: one that's saved; without: a new one. */
export default function ShaderDialog({ edit, onClose, onDone }: { edit?: SavedWallpaper; onClose: () => void; onDone: (w: SavedWallpaper) => void }) {
  const [name, setName] = useState(edit?.name ?? '');
  const [code, setCode] = useState('');
  const [rest, setRest] = useState<number | undefined>();
  const [problem, setProblem] = useState<Problem | null>(null);
  /** The code that was last found to work, and what it's called among the
   * sources. */
  const [works, setWorks] = useState<{ code: string; draft: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [playing, setPlaying] = useState(!reducedMotion());
  const [saving, setSaving] = useState(false);
  useEmitter(animationPrefs);
  const field = useRef<CodeFieldHandle>(null), file = useRef<HTMLInputElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const painter = useRef<Painter | null>(null), clock = useRef(PICTURE_TIME);

  useEffect(() => () => { painter.current?.free(); painter.current = null; }, []);

  const id = edit && shaderOf(edit.value);
  useEffect(() => {
    if (!id) return;
    sources.load(id).then(() => {
      const s = sources.get(id)!;
      setCode(s.code);
      setRest(s.rest);
      if (s.rest !== undefined) { clock.current = s.rest; setPlaying(false); }
    }, (e) => setProblem({ text: `Couldn’t read it: ${e.message || e}` }));
  }, [id]);

  // Compile it, and once it works, test how fast it is.
  useEffect(() => {
    if (!code.trim()) { if (!id) setProblem(null); setWorks(null); return; }
    let here = true;
    const t = setTimeout(async () => {
      const fail = (p: Problem) => { if (here) { setWorks(null); setProblem(p); } };
      const no = refusal(code);
      if (no) { fail(no); return; }
      const draft = newDraft();
      sources.put(draft, { code });
      try {
        painter.current ??= new Painter(document.createElement('canvas'));
        painter.current.prepare(draft);
        if (animationPrefs.speed(draft) === undefined) {
          setTesting(true);
          await animationPrefs.measure(draft);
        }
        if (here) { setProblem(null); setWorks({ code, draft }); }
      } catch (e: any) {
        if (e instanceof ShaderMistake) { fail(firstMistake(e.message)); return; }
        painter.current?.free(); // (they may be gone)
        painter.current = null;
        fail({ text: `It can’t be used here: ${e.message || e}` });
      } finally {
        if (here) setTesting(false);
      }
    }, TYPING);
    return () => { here = false; clearTimeout(t); setTesting(false); };
  }, [code, id]);

  const ok = works?.code === code && !problem;
  const ms = ok ? animationPrefs.speed(works.draft) : undefined;
  const moves = ms !== undefined && !hopeless(ms);
  const draw = () => {
    if (!painter.current || !canvas.current || !works || ms === undefined) return;
    const k = restSize(ms), w = Math.ceil(WIDTH * k), h = Math.ceil(HEIGHT * k);
    try { painter.current.draw(works.draft, clock.current, w, h); } catch { return; }
    canvas.current.getContext('2d')!.drawImage(painter.current.canvas, 0, 0, WIDTH, HEIGHT);
  };
  useEffect(() => {
    if (ms === undefined) return;
    draw();
    if (!playing || !moves) return;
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
  }, [ok, works, playing, moves]);

  const moment = (t: number) => { setPlaying(false); setRest(t); clock.current = t; draw(); };
  const open = async (f?: File) => {
    if (!f) return;
    setCode(await f.text());
    if (!name) setName(f.name.replace(/\.\w+$/, '').replace(/[-_]+/g, ' '));
  };
  const save = async () => {
    if (!ok || saving) return;
    setSaving(true);
    const source = { code, rest }, text = sourceText(source), called = name.trim() || 'My shader';
    try {
      const at = id ? ownFile(id)! : await api.addShader(called, text);
      if (id) await api.saveShader(at, text);
      const value = ownShader(at);
      sources.put(shaderOf(value)!, source);
      onDone({ name: called, value });
    } catch (e: any) {
      setProblem({ text: `Couldn’t save it: ${e.message || e}` });
      setSaving(false);
    }
  };

  return (
    <Dialog title={edit ? 'Edit the shader' : 'Add a shader'} size="lg" className="shader-dialog" onClose={onClose} actions={<>
      <Button icon={FileUp} variant="plain" onClick={() => file.current?.click()}>Open a file…</Button>
      <input ref={file} type="file" accept=".glsl,.frag,.fs,.txt" hidden onChange={(e) => { open(e.target.files?.[0]); e.target.value = ''; }} />
      <span className="set-grow" />
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={!ok || saving} onClick={save}>{edit ? 'Save' : 'Add'}</Button>
    </>}>
      <div className="shader-columns">
        <div className="shader-column">
          <label className="shader-label">Name<TextField value={name} maxLength={40} onChange={setName} /></label>
          <div className="shader-label">
            <span aria-hidden>Code</span>
            <CodeField ref={field} autoFocus label="Code" describedBy="shader-says" value={code} colours={colours} errorLine={problem?.line} invalid={!!problem} onChange={setCode} />
          </div>
          <p id="shader-says" role="status" className={cls('shader-says', problem ? 'k-error' : 'k-weak')}>
            {problem ? <>
              {problem.line !== undefined && <><button type="button" className="shader-line" onClick={() => field.current?.showLine(problem.line!)}>Line {problem.line}</button>: </>}
              {problem.text}
            </> : !code.trim() ? (id ? '' : NO_CODE) : testing ? 'Testing it…' : ok ? 'It works.' : ''}
          </p>
        </div>
        <div className="shader-column">
          <div className={cls('shader-view', !ok && 'old')}>
            <canvas ref={canvas} width={WIDTH} height={HEIGHT} role="img" aria-label="How it looks" />
            {ok && moves && <button type="button" onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</button>}
          </div>
          <div className="shader-label">
            Speed on this device
            <span role="status" className={cls('shader-speed', 'k-weak')}>
              {ms === undefined ? (testing ? 'Testing…' : 'Tested once it works.') : `${sentence(heaviness(ms))}: ${frameTime(ms)}.${weight(ms) === 'heavy' || animationPrefs.animate === 'off' ? ` ${comesOfIt(ms, animationPrefs.animate)}` : ''}`}
            </span>
          </div>
          <div className="shader-label">
            <span aria-hidden>Stands still</span>
            <Select value={rest === undefined ? 'stop' : 'at'} label="Stands still" options={[['stop', 'Wherever it stops'], ['at', 'At a moment you choose']]}
              onChange={(v) => { if (v === 'at') moment(Math.min(LAST_MOMENT, Math.round(clock.current * 10) / 10)); else { setRest(undefined); setPlaying(!reducedMotion()); } }} />
            {rest !== undefined && <>
              <Slider value={rest} min={0} max={LAST_MOMENT} step={0.1} label="The moment it stands still at" format={(v) => `${v.toFixed(1)} s`} onChange={moment} />
              <span className="shader-speed k-weak">After moving, it slows down and fades to this picture.</span>
            </>}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

const sentence = (s: string) => s[0].toUpperCase() + s.slice(1);
