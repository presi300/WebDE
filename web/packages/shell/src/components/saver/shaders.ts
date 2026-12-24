// Animated wallpapers: WebGL shaders, drawn by this browser. The built-in
// ones are here; the user's own come from the server (sources.ts).
//
// Each is a function of the place on the screen (u: 0 to 1), its
// proportions (asp) and the time (t), and has to look good at any time, as
// it can stop at any. They're WebDE's own.

import { ownFile } from '../../shell/wallpapers';
import type { Channel, Plan } from './files';
import { firstMistake, INPUTS, notGiven, program as complete, refusal, type Input, type Problem } from './glsl';
import { FRAME_RATE } from './motion';
import { sources } from './sources';

/** A frame isn't drawn at more than this many pixels per CSS pixel. */
const MAX_DPR = 2;
/** The time a picture of one is taken at. */
export const PICTURE_TIME = 24;
/** The built-in ones' time runs this much faster than the clock; the user's
 * own go as they were made to. */
const BUILT_IN_PACE = 1.5;
export const paceOf = (id: string) => (ownFile(id) === null ? BUILT_IN_PACE : 1);

const NOISE = `
float h(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<4;i++){v+=a*n(p);p=p*2.03+17.1;a*=.5;}return v;}
vec3 stars(vec2 u,float asp,float t){
  vec2 p=u*vec2(asp,1.)*46.,i=floor(p),c=fract(p)-.5;
  float r=h(i);
  vec2 o=(vec2(h(i+3.1),h(i+7.7))-.5)*.7;
  return vec3(.85,.9,1.)*step(.93,r)*smoothstep(.07,.0,length(c-o))*(.55+.45*sin(t*1.4+r*90.));
}`;

const SCENES: Record<string, string> = {
  // Waves at dusk, the nearer the darker.
  tides: `vec3 scene(vec2 u,float asp,float t){
  vec3 c=mix(vec3(.92,.52,.40),vec3(.16,.13,.33),smoothstep(.40,.98,u.y+.04*sin(u.x*2.+t*.1)));
  c+=vec3(.9,.45,.25)*.35*exp(-9.*length((u-vec2(.68,.55))*vec2(asp*.6,1.)));
  c+=stars(u,asp,t)*smoothstep(.72,.95,u.y);
  for(int i=0;i<8;i++){
    float k=float(i)/7.,x=u.x*asp;
    float y=.57-k*.56+(.018+.05*k)*(sin(x*(3.4-k*1.7)+t*(.16+.2*k)+float(i)*2.1)+.5*sin(x*(6.3-k*2.)-t*(.12+.13*k)+float(i)*4.7));
    vec3 w=mix(vec3(.62,.36,.44),vec3(.035,.08,.16),pow(k,.62));
    w+=vec3(.95,.62,.50)*.30*(1.-k)*exp(-(y-u.y)*34.);
    w+=vec3(.25,.55,.62)*.16*k*exp(-(y-u.y)*20.);
    c=mix(c,w,smoothstep(y+.0022+.002*k,y,u.y));
  }
  return c;
}`,
  // Curtains of light over dark hills.
  lights: `vec3 scene(vec2 u,float asp,float t){
  vec3 c=mix(vec3(.035,.05,.11),vec3(.02,.02,.06),u.y)+stars(u,asp,t);
  float x=u.x*asp;
  for(int i=0;i<4;i++){
    float f=float(i);
    float d=u.y-(.40+.09*f+.16*(fbm(vec2(x*.9+f*5.,t*.035+f))-.5)*2.);
    float ray=.45+.75*fbm(vec2(x*9.+f*31.+2.*fbm(vec2(x*2.,t*.06)),t*.10+f*3.));
    float g=smoothstep(-.035,.02,d)*exp(-max(d,0.)*(5.5-f*.6))*ray*(.35+.9*n(vec2(x*1.1-t*.05,f*9.)));
    c+=g*mix(vec3(.10,.82,.56),vec3(.46,.28,.95),clamp(d*2.6+f*.12,0.,1.))*.72;
  }
  float r=.15+.07*fbm(vec2(x*1.6,3.))+.03*n(vec2(x*9.,1.));
  return mix(c,vec3(.012,.016,.035),smoothstep(r+.003,r,u.y));
}`,
};

// (A little noise at the end: smooth skies would show steps.)
const fragment = (scene: string) => `precision highp float;
uniform vec2 u_size;
uniform float u_time;
${NOISE}
${scene}
void main(){
  vec2 u=gl_FragCoord.xy/u_size;
  vec3 c=scene(u,u_size.x/u_size.y,u_time)+(h(gl_FragCoord.xy)-.5)/255.;
  gl_FragColor=vec4(c,1.);
}`;

/** What the built-in ones are given. */
const OWN_INPUTS: Record<string, Input> = { u_size: 'size', u_time: 'time' };
interface Uniform { at: WebGLUniformLocation | null; type: number; input: Input }
/** One pass, compiled. `from`: the pass each channel reads, by its number. */
interface Program { program: WebGLProgram; uniforms: Uniform[]; channels: Channel[]; from: number[]; read: boolean; before: boolean }
interface Made { passes: Program[]; pictures: Map<string, { texture: WebGLTexture; w: number; h: number }>; grows: boolean; aside: boolean }
/** What passes draw into: each has a picture, or two, of which `now` is the
 * last finished one. */
interface Aside { w: number; h: number; time: number; frame: number; now: number; pictures: ({ texture: WebGLTexture; into: WebGLFramebuffer }[] | null)[] }
/** Programs kept by one Painter: typing in the editor makes many. */
const MAX_PROGRAMS = 12;
/** Passes are drawn with this many pixels at most (a bit over 1080p): each
 * keeps pictures of 16 bytes a pixel. */
const MAX_ASIDE = 2_400_000;
/** Pictures are drawn with sides this long at most. */
const MAX_PICTURE = 4096;
/** Running up to a moment (`runUp`) holds up the page this long at a time, and
 * is given up after this long, in ms: it's good enough then. */
const RUN_SLICE = 8, RUN_UP = 15_000;
/** The longest step from one frame to the next that a shader is told, in
 * seconds. */
const MAX_STEP = 0.1;

/** The browser's graphics stopped (a driver that was held up starts again). */
export class GraphicsLost extends Error {}
/** A shader with a mistake in it, or one that can't be a wallpaper. */
export class ShaderMistake extends Error {
  constructor(readonly problem: Problem) { super(problem.text); }
}

/** An input's value, as four numbers: a shader takes as many as it wants. */
function given(input: Input, at: Moment): [number, number, number, number] {
  switch (input) {
    case 'size': return [at.w, at.h, 1, 0];
    case 'time': return [at.time, 0, 0, 0];
    case 'step': return [at.step, 0, 0, 0];
    case 'rate': return [FRAME_RATE, 0, 0, 0];
    case 'frame': return [at.frame, 0, 0, 0];
    case 'date': {
      const d = new Date();
      return [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()];
    }
    default: return [0, 0, 0, 0];
  }
}
interface Moment { w: number; h: number; time: number; frame: number; step: number }

const VERTEX = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
/** Shows a pass that was drawn aside. */
const SHOW = 'precision highp float;uniform sampler2D iChannel0;uniform vec2 u_size;void main(){gl_FragColor=texture2D(iChannel0,gl_FragCoord.xy/u_size);}';

/** Draws shaders into a canvas. Throws where the browser can't (no WebGL). */
export class Painter {
  private gl: WebGL2RenderingContext;
  private newer: boolean;
  private programs = new Map<string, Made>();
  private asides = new Map<string, Aside>();
  private samplers = new Map<string, WebGLSampler>();
  private show?: Program;

  /** `keep`: how many shaders with passes are gone on with, if several are
   * drawn in turns. */
  constructor(readonly canvas: HTMLCanvasElement, private keep = 1) {
    // (Kept after drawing: a still picture stays there, and screenshots
    // copy it.)
    const options: WebGLContextAttributes = { antialias: false, depth: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'low-power' };
    // (The user's own shaders need WebGL 2; the built-in ones don't.)
    const gl2 = canvas.getContext('webgl2', options) as WebGL2RenderingContext | null;
    const gl = gl2 ?? canvas.getContext('webgl', options) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('This browser can’t show animations, because it doesn’t support WebGL.');
    this.gl = gl;
    this.newer = !!gl2;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    // One triangle over everything.
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  private compile(vertex: string, code: string, files: string[]): WebGLProgram {
    const { gl } = this, program = gl.createProgram()!;
    const shader = (type: number, source: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(program, s);
      return s;
    };
    const parts = [shader(gl.VERTEX_SHADER, vertex), shader(gl.FRAGMENT_SHADER, code)];
    gl.bindAttribLocation(program, 0, 'a');
    gl.linkProgram(program);
    const works = gl.getProgramParameter(program, gl.LINK_STATUS), log = works ? '' : gl.getShaderInfoLog(parts[1]) || gl.getProgramInfoLog(program) || '';
    for (const s of parts) gl.deleteShader(s); // (once the program goes, too)
    this.checkLost();
    if (works) return program;
    gl.deleteProgram(program);
    throw new ShaderMistake(firstMistake(log, files));
  }

  /** What a program is given: only what it uses. Calls `unknown` for what
   * nobody gives it. */
  private uniforms(program: WebGLProgram, known: Record<string, Input>, channels: Channel[], unknown: (name: string, picture: boolean) => Problem): Uniform[] {
    const { gl } = this, out: Uniform[] = [];
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const info = gl.getActiveUniform(program, i)!, name = info.name.replace(/\W.*/, ''), input = Object.hasOwn(known, name) ? known[name] : undefined;
      const picture = !NUMBERS.some((t) => gl[t] === info.type);
      if (input === undefined || picture !== (typeof input === 'number') || (typeof input === 'number' && (!channels[input] || info.type !== gl.SAMPLER_2D))) {
        gl.deleteProgram(program);
        throw new ShaderMistake(unknown(name, picture));
      }
      out.push({ at: gl.getUniformLocation(program, info.name), type: info.type, input });
    }
    return out;
  }

  private make(id: string): Made {
    const plan = sources.plan(id);
    let made: Made;
    if (ownFile(id) === null) {
      if (!Object.hasOwn(SCENES, id)) throw new Error(`no shader ${id}`);
      const program = this.compile(VERTEX, fragment(SCENES[id]), []);
      const uniforms = this.uniforms(program, OWN_INPUTS, [], (name) => ({ text: name }));
      made = { passes: [{ program, uniforms, channels: [], from: [], read: false, before: false }], pictures: new Map(), grows: false, aside: false };
    } else {
      if (!this.newer) throw new Error('This browser can’t show custom shaders, because it doesn’t support WebGL 2.');
      if (!plan) throw new Error(`no shader ${id}`);
      made = this.makeOwn(id, plan);
    }
    const [oldest] = this.programs;
    if (oldest && this.programs.size >= MAX_PROGRAMS) {
      const { gl } = this;
      for (const p of oldest[1].passes) gl.deleteProgram(p.program);
      for (const p of oldest[1].pictures.values()) gl.deleteTexture(p.texture);
      this.programs.delete(oldest[0]);
    }
    this.programs.set(sources.key(id), made);
    return made;
  }

  private makeOwn(id: string, plan: Plan): Made {
    const passes: Program[] = [], pictures: Made['pictures'] = new Map();
    const files = plan.passes.map((p) => p.whole.files[0]);
    for (const { whole, read, before } of plan.passes) {
      const no = refusal(whole);
      if (no) throw new ShaderMistake(no);
      const program = this.compile(...complete(whole.code), whole.files);
      const uniforms = this.uniforms(program, INPUTS, whole.channels, (name, picture) => notGiven(whole, name, picture));
      passes.push({ program, uniforms, channels: whole.channels, from: whole.channels.map((c) => files.indexOf(c.file)), read, before });
      for (const c of whole.channels) {
        if (c?.picture && !pictures.has(c.file)) pictures.set(c.file, this.picture(sources.get(id)!.pictures![c.file].image));
      }
    }
    return { passes, pictures, grows: plan.grows, aside: passes.some((p) => p.read) };
  }

  private picture(image: ImageBitmap) {
    const { gl } = this, texture = gl.createTexture()!;
    const most = Math.min(MAX_PICTURE, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number), k = Math.min(1, most / Math.max(image.width, image.height));
    const [w, h] = [Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k))];
    let from: ImageBitmap | HTMLCanvasElement = image;
    if (k < 1) {
      from = Object.assign(document.createElement('canvas'), { width: w, height: h });
      from.getContext('2d')!.drawImage(image, 0, 0, w, h);
    }
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, from);
    gl.generateMipmap(gl.TEXTURE_2D);
    return { texture, w, h };
  }

  private checkLost() { if (this.gl.isContextLost()) throw new GraphicsLost('the browser’s graphics stopped'); }

  /** Compile it, if it isn't yet. Throws a ShaderMistake. */
  prepare(id: string): Made { return this.programs.get(sources.key(id)) ?? this.make(id); }

  /** What its passes draw into, `w` by `h`: what's there is scaled. */
  private aside(id: string, made: Made, w: number, h: number): Aside {
    const key = sources.key(id), { gl } = this, old = this.asides.get(key);
    if (old && old.w === w && old.h === h) return old;
    // Numbers as exact as simulations want them, where the browser has them.
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('This browser can’t show shaders with several passes.');
    const exact = !!gl.getExtension('EXT_color_buffer_float') && !!gl.getExtension('OES_texture_float_linear');
    const picture = () => {
      const texture = gl.createTexture()!, into = gl.createFramebuffer()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, exact ? gl.RGBA32F : gl.RGBA16F, w, h); // (all 0)
      gl.bindFramebuffer(gl.FRAMEBUFFER, into);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      return { texture, into };
    };
    const made2: Aside = { w, h, time: old?.time ?? 0, frame: old?.frame ?? 0, now: 0, pictures: made.passes.map((p) => (!p.read ? null : p.before ? [picture(), picture()] : [picture()])) };
    if (old) {
      made2.pictures.forEach((p, i) => {
        const from = old.pictures[i];
        if (!p || !from) return;
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from[from.length > 1 ? old.now : 0].into);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, p[0].into);
        gl.blitFramebuffer(0, 0, old.w, old.h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      });
      this.forget(key);
    }
    for (const k of [...this.asides.keys()].slice(0, Math.max(0, this.asides.size - this.keep + 1))) this.forget(k);
    this.asides.set(key, made2);
    this.checkLost();
    return made2;
  }

  private forget(key: string) {
    for (const p of this.asides.get(key)?.pictures.flatMap((two) => two ?? []) ?? []) {
      this.gl.deleteFramebuffer(p.into);
      this.gl.deleteTexture(p.texture);
    }
    this.asides.delete(key);
  }

  private sampler(c: Channel): WebGLSampler {
    const { gl } = this, kind = `${c.picture} ${c.nearest} ${c.wrap}`;
    let s = this.samplers.get(kind);
    if (!s) {
      this.samplers.set(kind, s = gl.createSampler()!);
      const wrap = { clamp: gl.CLAMP_TO_EDGE, repeat: gl.REPEAT, mirror: gl.MIRRORED_REPEAT }[c.wrap];
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, wrap);
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, wrap);
      gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, c.nearest ? gl.NEAREST : gl.LINEAR);
      gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, c.nearest ? gl.NEAREST : c.picture ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    }
    return s;
  }

  /** Draw one pass `into` a picture (null: the canvas). `read`: the picture a
   * channel reads. */
  private paint(p: Program, into: WebGLFramebuffer | null, at: Moment, read: (channel: Channel, pass: number) => { texture: WebGLTexture; w: number; h: number }) {
    const { gl } = this, sizes = new Float32Array(12);
    gl.useProgram(p.program);
    p.channels.forEach((c, n) => {
      const { texture, w, h } = read(c, p.from[n]);
      gl.activeTexture(gl.TEXTURE0 + n);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.bindSampler(n, this.sampler(c));
      sizes.set([w, h, 1], n * 3);
    });
    for (const { at: where, type, input } of p.uniforms) {
      const v = given(input, at);
      if (typeof input === 'number') gl.uniform1i(where, input);
      else if (input === 'sizes') gl.uniform3fv(where, sizes);
      else if (input === 'times') gl.uniform1fv(where, new Float32Array(4).fill(at.time));
      else if (type === gl.FLOAT) gl.uniform1f(where, v[0]);
      else if (type === gl.FLOAT_VEC2) gl.uniform2f(where, v[0], v[1]);
      else if (type === gl.FLOAT_VEC3) gl.uniform3f(where, v[0], v[1], v[2]);
      else if (type === gl.FLOAT_VEC4) gl.uniform4f(where, v[0], v[1], v[2], v[3]);
      else if (type === gl.INT) gl.uniform1i(where, Math.round(v[0]));
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, into);
    gl.viewport(0, 0, at.w, at.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** One frame of every pass; `show`: the last one on the canvas, too.
   * `still`: only show what there is, again. */
  private frame(made: Made, a: Aside, at: Moment, show: boolean, still = false) {
    const last = made.passes.length - 1, next = still ? a.now : 1 - a.now;
    made.passes.forEach((p, i) => {
      const own = a.pictures[i];
      if ((still && (i < last || own)) || (!own && !show)) return;
      this.paint(p, own ? own[own.length > 1 ? next : 0].into : null, at, (c, from) => {
        if (c.picture) return made.pictures.get(c.file)!;
        // Those drawn before it: from this frame. The others (and itself):
        // from the one before.
        const two = a.pictures[from]!;
        return { texture: two[two.length < 2 ? 0 : from < i ? next : a.now].texture, w: a.w, h: a.h };
      });
    });
    a.now = next;
    const own = a.pictures[last];
    if (!own || !show) return;
    // (Read by others, it was drawn aside.)
    if (!this.show) {
      const program = this.compile(VERTEX, SHOW, []), channel: Channel = { file: '', picture: false, nearest: true, wrap: 'clamp' };
      this.show = { program, uniforms: this.uniforms(program, { iChannel0: 0, u_size: 'size' }, [channel], (text) => ({ text })), channels: [channel], from: [0], read: false, before: false };
    }
    this.paint(this.show, null, at, () => ({ texture: own[own.length > 1 ? next : 0].texture, w: a.w, h: a.h }));
  }

  /** Draw it as it is at `time`. One that grows goes on by one frame instead,
   * if that's later than the last, and shows the last again if it isn't. */
  draw(id: string, time: number, w: number, h: number) {
    const { canvas } = this, made = this.prepare(id);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const at: Moment = { w, h, time, frame: Math.round(time * FRAME_RATE), step: 1 / FRAME_RATE };
    if (!made.aside) { this.paint(made.passes[0], null, at, (c) => made.pictures.get(c.file)!); return; }
    const a = this.aside(id, made, w, h);
    if (!made.grows) { this.frame(made, a, at, true); return; }
    const on = !a.frame || time > a.time;
    at.frame = on ? a.frame : a.frame - 1;
    at.step = on && a.frame ? Math.min(MAX_STEP, time - a.time) : 1 / FRAME_RATE;
    if (on) [a.time, a.frame] = [time, a.frame + 1];
    this.frame(made, a, at, true, !on);
  }

  /** Get one that grows to `time`, frame by frame, from the start if it's past
   * that. Others are there at once. Ends early when it's not wanted any more
   * (`wanted`), or takes too long. */
  async runUp(id: string, time: number, w: number, h: number, wanted: () => boolean = () => true, most = RUN_UP) {
    if (!sources.grows(id)) return;
    const made = this.prepare(id), key = sources.key(id), until = performance.now() + most;
    if ((this.asides.get(key)?.time ?? 0) > time) this.forget(key);
    this.aside(id, made, w, h);
    let many = 1;
    for (;;) {
      const a = this.asides.get(key);
      if (!a || !wanted() || a.time >= time || performance.now() > until) return;
      const start = performance.now();
      for (let i = 0; i < many && a.time < time; i++) {
        this.frame(made, a, { w: a.w, h: a.h, time: a.time, frame: a.frame, step: 1 / FRAME_RATE }, false);
        a.time = Math.min(time, a.time + 1 / FRAME_RATE);
        a.frame++;
      }
      this.finish();
      const took = performance.now() - start;
      many = took < RUN_SLICE / 2 ? many * 2 : took > RUN_SLICE ? Math.max(1, many >> 1) : many;
      await nap(took > RUN_SLICE ? took : 0); // (the page's turn)
    }
  }

  /** Wait until what was drawn is finished: reading a pixel back does. */
  finish() {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    this.gl.readPixels(0, 0, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, new Uint8Array(4));
    this.checkLost();
  }

  /** Give the graphics memory back now (the browser would in its own time). */
  free() { this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}

/** The types of uniforms that are numbers; the others are pictures. */
const NUMBERS = ['FLOAT', 'FLOAT_VEC2', 'FLOAT_VEC3', 'FLOAT_VEC4', 'INT', 'INT_VEC2', 'INT_VEC3', 'INT_VEC4', 'BOOL', 'BOOL_VEC2', 'BOOL_VEC3', 'BOOL_VEC4', 'FLOAT_MAT2', 'FLOAT_MAT3', 'FLOAT_MAT4'] as const;

/** The screen's full size, in pixels to draw `id`. */
export function fullSize(id: string): [number, number] {
  let k = Math.min(devicePixelRatio || 1, MAX_DPR);
  if (sources.plan(id)?.passes.some((p) => p.read)) k = Math.min(k, Math.sqrt(MAX_ASIDE / (innerWidth * innerHeight)));
  return [Math.max(1, Math.round(innerWidth * k)), Math.max(1, Math.round(innerHeight * k))];
}

const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** At most this many frames, for this long, are timed, in ms. */
const TEST_FRAMES = 24, TEST_TIME = 500;
/** Expected to take longer than this, a full frame isn't tried, in ms: the
 * page would stand still to prove it. */
const HOPELESS = 120;
/** The first guess is made with frames this much narrower and lower: two
 * sizes, as part of a frame's time doesn't depend on its size (a guess from
 * one small frame alone is far too high). */
const TINY = 8, SMALL = 4;

/** How long a full-size frame of `id` takes on this device, in ms: of
 * finished frames, as the browser draws later than it's asked to. */
export async function measure(id: string): Promise<number> {
  const painter = new Painter(document.createElement('canvas'));
  try {
    const once = (w: number, h: number, t: number) => {
      const start = performance.now();
      painter.draw(id, t, w, h);
      painter.finish();
      return performance.now() - start;
    };
    const [w, h] = fullSize(id);
    // (Later and later: one that grows does nothing for an earlier time.)
    let time = 0;
    const at = (by: number) => {
      const size = [Math.ceil(w / by), Math.ceil(h / by)] as const;
      once(...size, ++time); // (the first ones also prepare the shader)
      once(...size, ++time);
      return Math.min(once(...size, ++time), once(...size, ++time), once(...size, ++time));
    };
    const tiny = at(TINY);
    // (So slow that the rest doesn't matter.)
    if (tiny > HOPELESS) return tiny * TINY * TINY;
    const guess = tiny + Math.max(0, at(SMALL) - tiny) * (1 - 1 / TINY ** 2) / (1 / SMALL ** 2 - 1 / TINY ** 2);
    if (guess > HOPELESS) return guess;
    once(w, h, ++time);
    const took: number[] = [], until = performance.now() + TEST_TIME;
    for (let i = 0; i < TEST_FRAMES && performance.now() < until; i++) {
      took.push(once(w, h, time + (i + 1) / 30));
      if (i % 4 === 3) await nap(0);
    }
    return took.sort((a, b) => a - b)[took.length >> 1];
  } finally {
    painter.free();
  }
}

/** Small pictures of shaders that grow are gone on with for this many, and
 * run up for this long, in ms. */
const KEPT_PICTURES = 12, PICTURE_RUN_UP = 3000;
let pictures: Painter | null = null;
const small = () => (pictures ??= new Painter(document.createElement('canvas'), KEPT_PICTURES));

/** Draw a small picture of `id` into an ordinary canvas (`time`: another
 * moment of it). False where this browser can't. */
export function drawPicture(canvas: HTMLCanvasElement, id: string, time = PICTURE_TIME): boolean {
  try {
    const painter = small();
    painter.draw(id, time, canvas.width, canvas.height);
    canvas.getContext('2d')!.drawImage(painter.canvas, 0, 0);
    return true;
  } catch { return false; }
}

/** The same, for one that may have to run up to it first. */
export async function drawStill(canvas: HTMLCanvasElement, id: string, time = PICTURE_TIME): Promise<boolean> {
  try { await small().runUp(id, time, canvas.width, canvas.height, undefined, PICTURE_RUN_UP); } catch { return false; }
  return drawPicture(canvas, id, time);
}
