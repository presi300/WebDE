import { expect, test } from 'vitest';
import { editBetween, isBackspace, replacedBytes, type FieldText } from './textEdit';

/** A text with its caret or selection marked: "ab|c", "a[b]c". */
function field(marked: string): FieldText {
  const start = marked.search(/[|[]/), end = marked.includes('[') ? marked.indexOf(']') - 1 : start;
  return { text: marked.replace(/[|[\]]/g, ''), start, end };
}
const edit = (was: string, now: string) => editBetween(field(was), now);

test('typing', () => {
  expect(edit('say hel|', 'say hello')).toEqual({ before: 0, after: 0, text: 'lo' });
  expect(edit('a| b', 'aa b'), 'the same letter as before it').toEqual({ before: 0, after: 0, text: 'a' });
  expect(edit('a [bc] d', 'a x d'), 'over the selection').toEqual({ before: 0, after: 0, text: 'x' });
  expect(edit('a [bc] d', 'a b d'), 'which began the same').toEqual({ before: 0, after: 0, text: 'b' });
});

test('changing a word that’s there', () => {
  expect(edit('say teh |', 'say the ')).toEqual({ before: 3, after: 0, text: 'he ' });
  expect(edit('say t|eh now', 'say the now')).toEqual({ before: 0, after: 2, text: 'he' });
  expect(edit('one tow three|', 'one two three'), 'further back: up to the caret').toEqual({ before: 8, after: 0, text: 'wo three' });
});

test('characters of two units aren’t cut', () => {
  // (Both begin with the same unit, or end with it.)
  expect(edit('😀|', '😁')).toEqual({ before: 2, after: 0, text: '😁' });
  expect(edit('|\u{1F600}', '\u{1FA00}')).toEqual({ before: 0, after: 2, text: '\u{1FA00}' });
});

test('Backspace', () => {
  const is = (was: string, now: string) => isBackspace(field(was), edit(was, now));
  expect(is('abc|', 'ab')).toBe(true);
  expect(is('a😀|', 'a'), 'an emoji is one').toBe(true);
  expect(is('a [bc] d', 'a  d')).toBe(true);
  expect(is('one two|', 'one ')).toBe(false);
  expect(is('a|b', 'a')).toBe(false);
  expect(is('ab|', 'ac')).toBe(false);
});

test('lengths in UTF-8', () => {
  const was = field('é😀|ü');
  expect(replacedBytes(was, editBetween(was, ''))).toEqual([6, 2]);
});
