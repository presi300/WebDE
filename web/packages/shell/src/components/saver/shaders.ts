// The built-in animated wallpapers: WebGL shaders, drawn by this browser.
//
// Each is a function of the place on the screen (u: 0 to 1), its
// proportions (asp) and the time (t), and has to look good at any time, as
// it can stop at any. They're WebDE's own.

/** A frame isn't drawn at more than this many pixels per CSS pixel. */
const MAX_DPR = 2;
/** The time a picture of one is taken at. */
const PICTURE_TIME = 24;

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

interface Program { program: WebGLProgram; size: WebGLUniformLocation | null; time: WebGLUniformLocation | null }

/** Draws shaders into a canvas. Throws where the browser can't (no WebGL). */
export class Painter {
  private gl: WebGLRenderingContext;
  private programs = new Map<string, Program>();

  constructor(readonly canvas: HTMLCanvasElement) {
    // (Kept after drawing: a still picture stays there, and screenshots
    // copy it.)
    const gl = canvas.getContext('webgl', { antialias: false, depth: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'low-power' });
    if (!gl) throw new Error('no WebGL');
    this.gl = gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    // One triangle over everything.
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  private make(id: string): Program {
    const { gl } = this, program = gl.createProgram()!;
    for (const [type, source] of [
      [gl.VERTEX_SHADER, 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}'],
      [gl.FRAGMENT_SHADER, fragment(SCENES[id])],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(program, s);
    }
    gl.bindAttribLocation(program, 0, 'a');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`shader ${id}: ${gl.getProgramInfoLog(program)}`);
    const made = { program, size: gl.getUniformLocation(program, 'u_size'), time: gl.getUniformLocation(program, 'u_time') };
    this.programs.set(id, made);
    return made;
  }

  draw(id: string, time: number, w: number, h: number) {
    const { gl, canvas } = this;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const p = this.programs.get(id) ?? this.make(id);
    gl.viewport(0, 0, w, h);
    gl.useProgram(p.program);
    gl.uniform2f(p.size, w, h);
    gl.uniform1f(p.time, time);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Wait until what was drawn is finished: reading a pixel back does. */
  finish() { this.gl.readPixels(0, 0, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, new Uint8Array(4)); }

  /** Give the graphics memory back now (the browser would in its own time). */
  free() { this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}

/** The screen's full size, in pixels to draw. */
export function fullSize(): [number, number] {
  const k = Math.min(devicePixelRatio || 1, MAX_DPR);
  return [Math.max(1, Math.round(innerWidth * k)), Math.max(1, Math.round(innerHeight * k))];
}

const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** At most this many frames, for this long, are timed, in ms. */
const TEST_FRAMES = 24, TEST_TIME = 500;
/** Expected to take longer than this, a full frame isn't tried, in ms: the
 * page would stand still to prove it. */
const HOPELESS = 120;
/** The first guess is made with a frame this much narrower and lower. */
const GUESS = 4;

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
    const [w, h] = fullSize(), small = [Math.ceil(w / GUESS), Math.ceil(h / GUESS)] as const;
    // (The first ones also prepare the shader.)
    once(...small, 1);
    once(...small, 2);
    const guess = Math.min(once(...small, 3), once(...small, 4), once(...small, 5)) * GUESS * GUESS;
    if (guess > HOPELESS) return guess;
    once(w, h, 3);
    const took: number[] = [], until = performance.now() + TEST_TIME;
    for (let i = 0; i < TEST_FRAMES && performance.now() < until; i++) {
      took.push(once(w, h, 4 + i / 30));
      if (i % 4 === 3) await nap(0);
    }
    return took.sort((a, b) => a - b)[took.length >> 1];
  } finally {
    painter.free();
  }
}

let pictures: Painter | null = null;

/** Draw a small picture of `id` into an ordinary canvas (`time`: another
 * moment of it). False where this browser can't. */
export function drawPicture(canvas: HTMLCanvasElement, id: string, time = PICTURE_TIME): boolean {
  try {
    pictures ??= new Painter(document.createElement('canvas'));
    pictures.draw(id, time, canvas.width, canvas.height);
    canvas.getContext('2d')!.drawImage(pictures.canvas, 0, 0);
    return true;
  } catch { return false; }
}
