// What an input method did to the text it was given (see "input method" in
// keyboard.ts): the keysink holds the text around the app's caret, and only
// what it is afterwards tells what the input method meant. Phone keyboards
// correct a word that's there already, or compose it anew.

/** A field's text and its selection. */
export interface FieldText { text: string; start: number; end: number }

/** `text` in place of the selection and `before`/`after` characters (UTF-16
 * units) on either side of it. */
export interface Edit { before: number; after: number; text: string }

/** The smallest edit that makes `now` of `was`. It always takes in the
 * selection: apps can only be told of text beside their caret. */
export function editBetween(was: FieldText, now: string): Edit {
  const most = Math.min(was.text.length, now.length);
  let from = 0;
  while (from < Math.min(was.start, most) && was.text[from] === now[from]) from++;
  let tail = 0;
  while (tail < Math.min(was.text.length - was.end, most - from) && was.text[was.text.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  // Never half of a character of two units (emoji).
  const low = (s: string, i: number) => /[\uDC00-\uDFFF]/.test(s[i] ?? '');
  if (low(was.text, from) || low(now, from)) from--;
  if (tail && (low(was.text, was.text.length - tail) || low(now, now.length - tail))) tail--;
  return { before: was.start - from, after: was.text.length - tail - was.end, text: now.slice(from, now.length - tail) };
}

/** Whether the edit only deletes the character before the caret, or the
 * selection: what Backspace does. */
export function isBackspace(was: FieldText, e: Edit): boolean {
  if (e.text || e.after) return false;
  if (was.start < was.end) return !e.before;
  return [...was.text.slice(was.start - e.before, was.start)].length === 1;
}

const utf8 = new TextEncoder();

/** How much an edit replaces before and after the selection, in the bytes
 * Wayland counts in. */
export function replacedBytes(was: FieldText, e: Edit): [number, number] {
  const bytes = (from: number, to: number) => utf8.encode(was.text.slice(from, to)).length;
  return [bytes(was.start - e.before, was.start), bytes(was.end, was.end + e.after)];
}
