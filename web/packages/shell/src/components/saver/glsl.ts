// The code of the user's own shaders, as text: wrapping it so the browser can
// draw it, saying what's wrong with it, and its colours in the editor.
//
// They're written as on shadertoy.com: a mainImage function, with the time
// and the screen's size in iTime and iResolution.

import type { CodeToken } from '../../kit';

const INPUTS = ['iResolution', 'iTime', 'iTimeDelta', 'iFrameRate', 'iFrame', 'iMouse', 'iDate'];

/** As a whole shader (GLSL ES 3.00: for WebGL 2). The compiler counts lines
 * from the user's first. */
export const wrap = (code: string) => `#version 300 es
precision highp float;
precision highp int;
uniform vec3 iResolution;
uniform float iTime, iTimeDelta, iFrameRate;
uniform int iFrame;
uniform vec4 iMouse, iDate;
out vec4 webde_color;
void mainImage(out vec4, in vec2);
void main() { vec4 c = vec4(0, 0, 0, 1); mainImage(c, gl_FragCoord.xy); webde_color = vec4(c.rgb, 1); }
#line 1
${code}
`;

export interface Problem { text: string; line?: number }

const withoutComments = (code: string) => code.replace(/\/\/.*|\/\*[^]*?(?:\*\/|$)/g, (c) => c.replace(/[^\n]/g, ' '));

/** Why it can't be a wallpaper, as far as its text says. */
export function refusal(code: string): Problem | null {
  const plain = withoutComments(code);
  const needs = /\biChannel\w*|\bmainSound\b/.exec(plain);
  if (needs) {
    const line = plain.slice(0, needs.index).split('\n').length;
    return needs[0] === 'mainSound' ? { text: 'This one makes sound. Only pictures can be wallpapers.', line }
      : { text: `It needs a picture, sound or another shader (${needs[0]}). Only shaders that are complete by themselves work.`, line };
  }
  return /\bmainImage\s*\(/.test(plain) ? null : { text: 'There’s no mainImage function in it. WebDE takes shaders written as on shadertoy.com.' };
}

/** The first mistake a compiler's log tells of. */
export function firstMistake(log: string): Problem {
  const m = /ERROR: \d+:(\d+): ([^\n\0]+)/.exec(log);
  if (!m) return { text: log.replace(/\0/g, '').trim() || 'The browser can’t use it.' };
  const text = m[2].replace(/^'([^']*)' : /, (_, word) => (word ? `“${word}”: ` : ''));
  return { text, line: Number(m[1]) || undefined };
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
    else if (INPUTS.includes(word) || word.startsWith('gl_')) add(text, 'name');
    else if (/^\s*\(/.test(code.slice(at, at + 20))) add(text, 'call');
    else add(text);
  }
  add(code.slice(at));
  return out;
}
