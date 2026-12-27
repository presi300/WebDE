// The code of the user's own shaders, as text: making it one the browser can
// draw, saying what's wrong with it, and its colours in the editor.
//
// There are two kinds. Those written as on shadertoy.com have a mainImage
// function, and the time and the screen's size in iTime and iResolution. The
// others are whole shaders with a main function, which declare what they're to
// be given themselves: u_time and u_resolution in The Book of Shaders, time and
// resolution on GLSL Sandbox.

import type { CodeToken } from '@webde/kit';
import { withoutComments, type Whole } from './files';

export interface Problem {
  text: string;
  line?: number;
  /** Where the line is, for shaders in several files. */
  file?: string;
}

/** What a shader can be given, by the names it's known under. (The numbers:
 * its channels; `sizes` and `times`: theirs.) */
export type Input = 'size' | 'time' | 'step' | 'rate' | 'frame' | 'date' | 'mouse' | 'sizes' | 'times' | 0 | 1 | 2 | 3;
export const INPUTS: Record<string, Input> = {
  iResolution: 'size', iTime: 'time', iTimeDelta: 'step', iFrameRate: 'rate', iFrame: 'frame', iDate: 'date', iMouse: 'mouse',
  u_resolution: 'size', u_time: 'time', u_delta: 'step', u_frame: 'frame', u_date: 'date', u_mouse: 'mouse',
  resolution: 'size', time: 'time', mouse: 'mouse',
  iChannelResolution: 'sizes', iChannelTime: 'times', iChannel0: 0, iChannel1: 1, iChannel2: 2, iChannel3: 3,
};

const HIGH = 'precision highp float;\nprecision highp int;\n';
/** GLSL ES 3.00 (for WebGL 2), which a shader as on shadertoy.com is in. */
const wrap = (code: string) => `#version 300 es
${HIGH}precision highp sampler2D;
uniform vec3 iResolution;
uniform float iTime, iTimeDelta, iFrameRate;
uniform int iFrame;
uniform vec4 iMouse, iDate;
uniform sampler2D iChannel0, iChannel1, iChannel2, iChannel3;
uniform vec3 iChannelResolution[4];
uniform float iChannelTime[4];
out vec4 webde_color;
void mainImage(out vec4, in vec2);
void main() { vec4 c = vec4(0, 0, 0, 1); mainImage(c, gl_FragCoord.xy); webde_color = c; }
#line 1 0
${code}
`;

// (v_texcoord: the place on the screen, 0 to 1, as The Book of Shaders' editor
// gives it.)
const VERTEX = 'attribute vec2 a;varying vec2 v_texcoord;void main(){v_texcoord=a*.5+.5;gl_Position=vec4(a,0.,1.);}';
const VERTEX_3 = '#version 300 es\nin vec2 a;out vec2 v_texcoord;void main(){v_texcoord=a*.5+.5;gl_Position=vec4(a,0.,1.);}';

/** As a vertex and a fragment shader for WebGL 2. The compiler counts the
 * lines of the user's files. */
export function program(code: string): [vertex: string, fragment: string] {
  const plain = withoutComments(code);
  if (!MAIN.test(plain)) return [VERTEX_3, wrap(code)];
  const version = Number(/^[ \t]*#[ \t]*version[ \t]+(\d+)/m.exec(plain)?.[1] ?? 100);
  // (Those have to come first, and WebGL 2 has the extensions built in.)
  const body = code.replace(/^[ \t]*#[ \t]*(?:version|extension)\b.*$/gm, '');
  if (version >= 300) return [VERTEX_3, `#version 300 es\n${HIGH}#line 1 0\n${body}\n`];
  // The older language as it is: the newer one took some names that shaders
  // use for functions of their own. Only dFdx and the like need the newer.
  if (!/\b(?:dFdx|dFdy|fwidth)\b/.test(plain)) return [VERTEX, `${HIGH}#line 1 0\n${body}\n`];
  const newer = body.replace(/\bgl_FragColor\b|\bgl_FragData\s*\[\s*0\s*\]/g, 'webde_color').replace(/\bvarying\b/g, 'in');
  return [VERTEX_3, `#version 300 es\n${HIGH}out vec4 webde_color;\n#line 1 0\n${newer}\n`];
}

const MAIN = /\bvoid\s+main\s*\(/;
const MAIN_IMAGE = /\bmainImage\s*\(/;
/** Whether it's a whole shader, not only a part of others. */
export const hasMain = (code: string) => { const plain = withoutComments(code); return MAIN.test(plain) || MAIN_IMAGE.test(plain); };

/** Where a name is first used, or one that matches. */
function find({ files, texts }: Whole, what: RegExp): { name: string; line: number; file: string } | null {
  for (const [i, text] of texts.entries()) {
    const plain = withoutComments(text), m = what.exec(plain);
    if (m) return { name: m[0], line: plain.slice(0, m.index).split('\n').length, file: files[i] };
  }
  return null;
}

/** Why it can't be drawn, as far as its text says. */
export function refusal(whole: Whole): Problem | null {
  if (whole.missing) return whole.missing;
  const plain = withoutComments(whole.code), sound = find(whole, /\bmainSound\b/);
  if (MAIN.test(plain)) return null; // (the compiler tells what it needs)
  if (sound) return { line: sound.line, file: sound.file, text: 'This shader produces sound. Only shaders that draw a picture can be used as wallpapers.' };
  for (let n = 0; n < 4; n++) {
    const given: unknown = whole.channels[n], at = given ? null : find(whole, new RegExp(`\\biChannel${n}\\b`));
    if (at) return notGiven(whole, at.name, true);
  }
  return MAIN_IMAGE.test(plain) ? null : { text: 'The shader has no mainImage or main function.' };
}

/** It uses something nobody gives it here. */
export function notGiven(whole: Whole, name: string, picture: boolean): Problem {
  const at = find(whole, new RegExp(`\\b${name}\\b`)), channel = /^iChannel[0-3]$/.test(name);
  return {
    line: at?.line, file: at?.file,
    text: channel ? `Choose what ${name} is, under Inputs.`
      : picture ? `It needs a picture (${name}). WebDE gives them as iChannel0 to iChannel3.` : `Nothing sets “${name}” here. Give it a value in the code.`,
  };
}

/** The first mistake a compiler's log tells of. */
export function firstMistake(log: string, files: string[]): Problem {
  const m = /ERROR: (\d+):(\d+): ([^\n\0]+)/.exec(log);
  if (!m) return { text: log.replace(/\0/g, '').trim() || 'The browser can’t use it.' };
  const text = m[3].replace(/^'([^']*)' : /, (_, word) => (word ? `“${word}”: ` : ''));
  return { text, line: Number(m[2]) || undefined, file: files[Number(m[1])] };
}

const KEYWORDS = 'attribute break case const continue default discard do else false flat for highp if in inout invariant layout lowp mediump out precision return smooth struct switch true uniform varying while';
const TYPES = /^(?:void|bool|int|uint|float|[biu]?vec[234]|mat[234](?:x[234])?|[iu]?sampler\w+)$/;
const KNOWN = new Set(KEYWORDS.split(' '));
const PARTS = /(\/\/.*|\/\*[^]*?(?:\*\/|(?![^])))|(^[ \t]*#(?:[^\n\\]|\\[^]?)*)|(\b0[xX][\da-fA-F]+[uU]?|(?:\b\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[uUfF]?)|([A-Za-z_]\w*)/gm;

/** The code in pieces, for its colours; joined, they're the code again. */
export function colours(code: string): CodeToken[] {
  const out: CodeToken[] = [];
  let at = 0;
  const add = (text: string, kind?: CodeToken['kind']) => {
    const last = out[out.length - 1];
    if (!text) return;
    if (last && last.kind === kind) last.text += text;
    else out.push({ text, kind });
  };
  for (const m of code.matchAll(PARTS)) {
    add(code.slice(at, m.index));
    at = m.index + m[0].length;
    const [text, comment, directive, number, word] = m;
    if (comment) add(text, 'comment');
    else if (directive) add(text, 'keyword');
    else if (number) add(text, 'number');
    else if (KNOWN.has(word)) add(text, 'keyword');
    else if (TYPES.test(word)) add(text, 'type');
    else if (word.startsWith('gl_') || (/^(?:i[A-Z]|u_)/.test(word) && Object.hasOwn(INPUTS, word))) add(text, 'name');
    else if (/^\s*\(/.test(code.slice(at, at + 20))) add(text, 'call');
    else add(text);
  }
  add(code.slice(at));
  return out;
}
