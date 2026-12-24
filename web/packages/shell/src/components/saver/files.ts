// A shader's files put together: what it takes in with #include, and the
// pictures and other shaders ("passes") it draws with, its channels. Browsers
// know neither, so these lines are read and taken out here. (The server finds
// the same files: src/server/shaders.rs.)
//
// Channels are written as VS Code's Shader Toy has them:
//   #iChannel0 "noise.png"          a picture
//   #iChannel1 "bufferA.glsl"       what another shader draws
//   #iChannel2 "self"               its own picture, a frame ago
//   #iChannel0::WrapMode "Clamp"    and MinFilter, MagFilter

import type { Problem } from './glsl';

/** The other files of a shader: where they are, and their code. */
export type Parts = Record<string, string>;

/** What iChannel0 to 3 read. */
export interface Channel {
  /** Another pass, or a picture: where it is. */
  file: string;
  picture: boolean;
  nearest: boolean;
  wrap: 'clamp' | 'repeat' | 'mirror';
}
export const CHANNELS = [0, 1, 2, 3];

/** One shader with what it takes in, as one text. Compilers count the lines
 * of each file by itself (#line), and give the file's number. */
export interface Whole {
  code: string;
  /** Where each file is, by its number: the shader itself is the first. */
  files: string[];
  /** Each file's own text, without the lines only WebDE reads. */
  texts: string[];
  /** By number; those without anything are left out. */
  channels: Channel[];
  /** Something it needs that isn't there. */
  missing?: Problem & { places: string[] };
}

/** One that's drawn: the last is what shows. */
export interface Pass {
  whole: Whole;
  /** Others (or itself) read its picture, so it's drawn aside. */
  read: boolean;
  /** Read before it's drawn again: the picture of the frame before is kept. */
  before: boolean;
}

/** All it takes to draw one, in the order it's drawn. */
export interface Plan {
  passes: Pass[];
  /** Each frame depends on the ones before: it can only be drawn from the
   * start on. */
  grows: boolean;
}

/** Without its comments, every character still in its place. */
export const withoutComments = (code: string) => code.replace(/\/\/.*|\/\*[^]*?(?:\*\/|$)/g, (c) => c.replace(/[^\n]/g, ' '));

const LINE = /^[ \t]*#[ \t]*(?:include[ \t]*["<]([^">\n]+)[">]|iChannel([0-3])(?:::(\w+))?[ \t]+"([^"\n]*)").*$/gm;
const PICTURE = /\.(?:png|jpe?g|webp)$/i;
export const isPicture = (file: string) => PICTURE.test(file);

interface Line { at: number; end: number; line: number; include?: string; channel?: number; setting?: string; value: string }

/** The lines of `code` that only WebDE reads. (Not those in comments; but
 * what looks like a comment in them is part of a name.) */
function ownLines(code: string): Line[] {
  const plain = withoutComments(code);
  return [...code.matchAll(LINE)].filter((m) => plain.slice(m.index).trimStart().startsWith('#') && plain[m.index + m[0].indexOf('#')] === '#').map((m) => ({
    at: m.index, end: m.index + m[0].length, line: code.slice(0, m.index).split('\n').length,
    include: m[1], channel: m[2] === undefined ? undefined : Number(m[2]), setting: m[3], value: (m[1] ?? m[4]).replace(/^file:\/\//, ''),
  }));
}

/** The files named in `code`, as they're written there. */
export const named = (code: string): string[] => ownLines(code).filter((l) => !l.setting && l.value && l.value !== 'self').map((l) => l.value);

/** What's written for iChannel `n` in `code`. */
export const channelIn = (code: string, n: number): string | undefined => ownLines(code).find((l) => l.channel === n && !l.setting)?.value;

/** The channels `code` reads. */
export function channelsUsed(code: string): number[] {
  const plain = withoutComments(withoutOwnLines(code));
  return CHANNELS.filter((n) => new RegExp(`\\biChannel${n}\\b`).test(plain));
}

/** `code` with iChannel `n` reading `value`, or nothing. */
export function withChannel(code: string, n: number, value: string | null): string {
  const old = ownLines(code).find((l) => l.channel === n && !l.setting), line = `#iChannel${n} "${value}"`;
  if (old) return value === null ? code.slice(0, old.at) + code.slice(old.end).replace(/^\n/, '') : code.slice(0, old.at) + line + code.slice(old.end);
  if (value === null) return code;
  // After the other channels, which are first.
  const lines = code.split('\n');
  let at = 0;
  while (/^\s*#\s*iChannel/.test(lines[at] ?? '')) at++;
  lines.splice(at, 0, line);
  return lines.join('\n');
}

const withoutOwnLines = (code: string) => {
  let out = '', at = 0;
  for (const l of ownLines(code)) { out += code.slice(at, l.at); at = l.end; }
  return out + code.slice(at);
};

/** The folder a file is in, with its slash. */
export const folderOf = (file: string) => file.slice(0, file.lastIndexOf('/') + 1);
export const baseName = (file: string) => file.slice(file.lastIndexOf('/') + 1);

/** `file` as seen from `folder`. (`..` doesn't lead out.) */
export function beside(folder: string, file: string): string {
  const parts = folder.split('/').filter(Boolean);
  for (const p of file.split('/')) {
    if (p === '..') parts.pop();
    else if (p && p !== '.') parts.push(p);
  }
  return parts.join('/');
}

/** Where a file named in `from` can be: next to that, next to the shader,
 * and from the top. */
export const places = (main: string, from: string, file: string) => [...new Set([folderOf(from), folderOf(main), ''].map((f) => beside(f, file)))];

/** `code`, at `file`, with what it takes in: each file once, where it's first
 * asked for (so files can take in each other). */
export function assemble(main: string, file: string, code: string, parts: Parts, pictures: ReadonlySet<string>): Whole {
  const whole: Whole = { code: '', files: [file], texts: [withoutOwnLines(code)], channels: [] };
  const settings: Line[] = [], own = [code];
  const expand = (n: number): string => {
    const from = whole.files[n], text = own[n];
    let out = '', at = 0;
    for (const l of ownLines(text)) {
      out += text.slice(at, l.at);
      at = l.end;
      if (l.setting) { settings.push(l); continue; }
      if (l.value === 'self' && l.channel !== undefined) { whole.channels[l.channel] = { file, picture: false, nearest: false, wrap: 'clamp' }; continue; }
      const picture = l.channel !== undefined && isPicture(l.value), all = places(main, from, l.value);
      const found = /^\w+:/.test(l.value) ? undefined : all.find((p) => (picture ? pictures.has(p) : p === main || p === file || Object.hasOwn(parts, p)));
      if (found === undefined) {
        whole.missing ??= { text: /^https?:/.test(l.value) ? 'Pictures from other websites aren’t loaded. Save the picture and choose it here.' : `There’s no file “${l.value}”.`, line: l.line, file: from, places: all };
      } else if (l.channel !== undefined) {
        whole.channels[l.channel] = { file: found, picture, nearest: false, wrap: picture ? 'repeat' : 'clamp' };
      } else if (!whole.files.includes(found)) {
        const i = whole.files.push(found) - 1;
        own.push(parts[found]);
        whole.texts.push(withoutOwnLines(parts[found]));
        out += `#line 1 ${i}\n${expand(i)}\n#line ${l.line + 1} ${n}`;
      }
    }
    return out + text.slice(at);
  };
  whole.code = expand(0);
  for (const { channel, setting, value } of settings) {
    const c = whole.channels[channel!];
    if (!c) continue;
    if (setting === 'WrapMode') c.wrap = /^clamp/i.test(value) ? 'clamp' : /^mirror/i.test(value) ? 'mirror' : 'repeat';
    else if (setting === 'MinFilter' || setting === 'MagFilter') c.nearest = /^nearest/i.test(value);
  }
  return whole;
}

/** The shader at `main` and all it draws with, in the order it's drawn: what
 * others read first. Where they read each other in a circle, by name, as on
 * shadertoy.com (Buffer A, Buffer B…); the shader itself is always last. */
export function plan(main: string, code: string, parts: Parts = {}, pictures: ReadonlySet<string> = new Set()): Plan {
  const all = new Map<string, Whole>(), texts: Parts = { ...parts, [main]: code };
  const visit = (file: string) => {
    if (all.has(file)) return;
    const whole = assemble(main, file, texts[file], parts, pictures);
    all.set(file, whole);
    for (const c of whole.channels) if (c && !c.picture) visit(c.file);
  };
  visit(main);
  const reads = (file: string) => all.get(file)!.channels.filter((c) => c && !c.picture).map((c) => c.file);
  const left = [...all.keys()].filter((f) => f !== main).sort(), order: string[] = [];
  while (left.length) {
    const next = Math.max(0, left.findIndex((f) => reads(f).every((r) => r === f || r === main || order.includes(r))));
    order.push(...left.splice(next, 1));
  }
  order.push(main);
  const passes = order.map((file, i) => ({
    whole: all.get(file)!,
    read: order.some((f) => reads(f).includes(file)),
    before: order.some((f, j) => j <= i && reads(f).includes(file)),
  }));
  return { passes, grows: passes.some((p) => p.before) };
}
