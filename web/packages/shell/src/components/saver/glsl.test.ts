import { describe, expect, test } from 'vitest';
import { colours, firstMistake, refusal } from './glsl';
import { parseSource, sourceText } from './sources';

const GOOD = `// iChannel0 in a comment is fine
void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  fragColor = vec4(fragCoord / iResolution.xy, .5 + 5e-1 * sin(iTime), 1.0); /* a
  longer one */
}`;

describe('what can be a wallpaper', () => {
  test('a complete one', () => expect(refusal(GOOD)).toBeNull());
  test('not one that needs more, and where it says so', () => {
    expect(refusal(GOOD.replace('vec4(fragCoord', 'texture(iChannel0, fragCoord) + vec4(fragCoord'))).toMatchObject({ line: 3, text: expect.stringContaining('iChannel0') });
    expect(refusal(`${GOOD}\nvec2 mainSound(int s, float t) { return vec2(0); }`)).toMatchObject({ line: 6 });
    expect(refusal('void main() {}')?.text).toContain('mainImage');
  });
});

test('a compiler’s first mistake', () => {
  expect(firstMistake("ERROR: 0:13: 'fold' : undeclared identifier\nERROR: 0:14: 'x' : syntax error\n\0")).toEqual({ line: 13, text: '“fold”: undeclared identifier' });
  expect(firstMistake("ERROR: 0:2: '' : missing something")).toEqual({ line: 2, text: 'missing something' });
  expect(firstMistake('').text).not.toBe('');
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
