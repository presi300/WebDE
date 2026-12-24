import { describe, expect, test } from 'vitest';
import { assemble, channelIn, channelsUsed, named, plan, withChannel } from './files';
import { colours, firstMistake, hasMain, program, refusal as refused } from './glsl';
import { parseSource, sourceText } from './sources';

const GOOD = `// iChannel0 in a comment is fine
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  fragColor = vec4(fragCoord / iResolution.xy, .5 + 5e-1 * sin(iTime), 1.0); /* a
  longer one */
}`;

const refusal = (code: string, parts = {}) => refused(assemble('a.glsl', 'a.glsl', code, parts, new Set()));

describe('what can be a wallpaper', () => {
  test('a complete one', () => expect(refusal(GOOD)).toBeNull());
  test('one with a main function', () => expect(refusal('uniform float u_time;\nvoid main() {}')).toBeNull());
  test('not one that needs more, and where it says so', () => {
    expect(refusal(GOOD.replace('vec4(fragCoord', 'texture(iChannel0, fragCoord) + vec4(fragCoord'))).toMatchObject({ line: 3, text: expect.stringContaining('iChannel0') });
    expect(refusal(`${GOOD}\nvec2 mainSound(int s, float t) { return vec2(0); }`)).toMatchObject({ line: 6 });
    expect(refusal('float x;')?.text).toContain('mainImage');
  });
});

test('a compiler’s first mistake', () => {
  expect(firstMistake("ERROR: 0:13: 'fold' : undeclared identifier\nERROR: 0:14: 'x' : syntax error\n\0", ['a'])).toEqual({ file: 'a', line: 13, text: '“fold”: undeclared identifier' });
  expect(firstMistake("ERROR: 0:2: '' : missing something", ['a'])).toEqual({ file: 'a', line: 2, text: 'missing something' });
  expect(firstMistake('', []).text).not.toBe('');
});

describe('colours', () => {
  const kind = (code: string, text: string) => colours(code).find((t) => t.text === text)?.kind;
  test('each kind', () => {
    expect(kind(GOOD, '// iChannel0 in a comment is fine')).toBe('comment');
    expect(kind(GOOD, '/* a\n  longer one */')).toBe('comment');
    expect(kind(GOOD, 'out')).toBe('keyword');
    expect(kind(GOOD, 'void')).toBe('type');
    expect(kind(GOOD, 'mainImage')).toBe('call');
    expect(kind(GOOD, 'iTime')).toBe('name');
    for (const n of ['.5', '5e-1', '1.0']) expect(kind(GOOD, n)).toBe('number');
    expect(kind('#define A 1\nint b;', '#define A 1')).toBe('keyword');
    expect(kind('int a = 0xFFu;', '0xFFu')).toBe('number');
    expect(kind('float p2 = 1.;', '2')).toBeUndefined();
  });
  test('nothing of the code is lost', () => {
    for (const code of [GOOD, '', '/* not closed', 'a ///* b\n#x \\\ny 0xFFu ünï @ $']) expect(colours(code).map((t) => t.text).join('')).toBe(code);
  });
});

test('the moment it stands still at is in its file', () => {
  const text = sourceText({ code: GOOD, rest: 12.34 });
  expect(text.startsWith(GOOD)).toBe(true);
  expect(parseSource(text)).toEqual({ code: GOOD, rest: 12.3 });
  expect(parseSource(GOOD)).toEqual({ code: GOOD });
  expect(sourceText({ code: GOOD })).toBe(GOOD);
});

describe('a main function of its own', () => {
  test('the older language stays as it is, unless it uses dFdx', () => {
    const old = '#extension GL_OES_standard_derivatives : enable\nvarying vec2 v_texcoord;\nvoid main() { gl_FragColor = vec4(1); }';
    expect(program(old)[1]).not.toMatch(/#version|#extension|webde_color/);
    const newer = program(old.replace('vec4(1)', 'vec4(fwidth(v_texcoord.x))'))[1];
    expect(newer).toContain('#version 300 es');
    expect(newer).toContain('in vec2 v_texcoord');
    expect(newer).toContain('webde_color = vec4(fwidth');
  });
  test('the newer one', () => {
    const [, made] = program('#version 330 core\nout vec4 c;\nvoid main() { c = vec4(1); }');
    expect(made.match(/#version.*/g)).toEqual(['#version 300 es']);
  });
  test('a part has none', () => {
    expect(hasMain('// void main()\nfloat f() { return 1.; }')).toBe(false);
    expect(hasMain('void main(void) {}')).toBe(true);
  });
});

describe('in several files', () => {
  const main = 'float a;\n#include "lib/b.glsl"\n// #include "no.glsl"\nvoid main() {}';
  test('each is put in once, with its lines counted', () => {
    const whole = plan('S/S.glsl', main, { 'S/lib/b.glsl': '#include "c.glsl"\nfloat b;', 'S/lib/c.glsl': '#include <b.glsl>\nfloat c;', 'lib/b.glsl': 'another' }).passes[0].whole;
    expect(whole.missing).toBeUndefined();
    expect(whole.files).toEqual(['S/S.glsl', 'S/lib/b.glsl', 'S/lib/c.glsl']);
    expect(whole.code.split('\n')).toEqual(['float a;', '#line 1 1', '#line 1 2', '', 'float c;', '#line 2 1', 'float b;', '#line 3 0', '// #include "no.glsl"', 'void main() {}']);
  });
  test('next to the shader, or from the top', () => {
    expect(plan('S/S.glsl', '#include "x/y.glsl"', { 'x/y.glsl': '#include "z.glsl"', 'S/z.glsl': '' }).passes[0].whole.files).toEqual(['S/S.glsl', 'x/y.glsl', 'S/z.glsl']);
  });
  test('one that isn’t there, and mistakes in the others', () => {
    expect(refusal(main)).toMatchObject({ line: 2, file: 'a.glsl', places: ['lib/b.glsl'] });
    expect(refusal('#include "b.glsl"\nvoid mainImage() {}', { 'b.glsl': '\niChannel0' })).toMatchObject({ line: 2, file: 'b.glsl' });
    expect(firstMistake("ERROR: 1:3: 'x' : no", ['a', 'b'])).toMatchObject({ line: 3, file: 'b' });
  });
  test('what it takes in', () => expect(named(main)).toEqual(['lib/b.glsl']));
});

describe('channels', () => {
  const image = '#iChannel0 "file://bufferA.glsl"\n#iChannel1 "noise.png"\n#iChannel1::MinFilter "Nearest"\nvoid mainImage() { iChannel0; iChannel1; }';
  const pictures = new Set(['F/noise.png']);
  const a = '#iChannel0 "self"\n#iChannel1 "bufferB.glsl"\nvoid mainImage() { iChannel0; iChannel1; }';
  const b = '#iChannel0 "bufferA.glsl"\nvoid mainImage() { iChannel0; }';

  test('what they read, and their lines taken out', () => {
    const { passes: [first, last], grows } = plan('F/F.glsl', image, { 'F/bufferA.glsl': 'void mainImage() {}' }, pictures);
    expect(first).toMatchObject({ read: true, before: false });
    expect(last.whole.channels).toEqual([{ file: 'F/bufferA.glsl', picture: false, nearest: false, wrap: 'clamp' }, { file: 'F/noise.png', picture: true, nearest: true, wrap: 'repeat' }]);
    expect(last.whole.code).toBe('\n\n\nvoid mainImage() { iChannel0; iChannel1; }');
    expect(refused(last.whole)).toBeNull();
    expect(grows).toBe(false);
  });
  test('passes that read each other go by name, and grow', () => {
    const made = plan('F.glsl', b.replace('A', 'B'), { 'bufferA.glsl': a, 'bufferB.glsl': b });
    expect(made.passes.map((p) => p.whole.files[0])).toEqual(['bufferA.glsl', 'bufferB.glsl', 'F.glsl']);
    expect(made.passes.map((p) => p.before)).toEqual([true, true, false]);
    expect(made.grows).toBe(true);
    expect(plan('F.glsl', '#iChannel0 "self"\nvoid mainImage() {}')).toMatchObject({ grows: true, passes: [{ read: true, before: true }] });
  });
  test('what’s read first is drawn first, whatever its name', () => {
    const made = plan('F.glsl', '#iChannel0 "a.glsl"', { 'a.glsl': '#iChannel0 "z.glsl"', 'z.glsl': '' });
    expect(made.passes.map((p) => p.whole.files[0])).toEqual(['z.glsl', 'a.glsl', 'F.glsl']);
    expect(made.grows).toBe(false);
  });
  test('a missing picture, one from elsewhere, and none chosen', () => {
    const problem = (code: string) => refused(plan('F.glsl', code).passes[0].whole);
    expect(problem(image.replace(/^.*\n/, ''))).toMatchObject({ line: 1, places: ['noise.png'] });
    expect(problem('#iChannel0 "https://example.com/a.png"')?.text).toContain('other websites');
    expect(problem('\nvoid mainImage() { texture(iChannel2, p); }')).toMatchObject({ line: 2, text: expect.stringContaining('iChannel2') });
  });
  test('changing them in the code', () => {
    expect(channelsUsed(`${image}\n// iChannel3`)).toEqual([0, 1]);
    expect(channelIn(image, 0)).toBe('bufferA.glsl');
    expect(withChannel(image, 0, 'self').split('\n')[0]).toBe('#iChannel0 "self"');
    expect(withChannel(withChannel('x\ny', 1, 'a.png'), 1, null)).toBe('x\ny');
    expect(withChannel('#iChannel0 "self"\nx', 1, 'a.png')).toBe('#iChannel0 "self"\n#iChannel1 "a.png"\nx');
  });
});
