// Text with simple formatting, as assistants write it: a part of Markdown.
// It's drawn as text, never as HTML, so nothing in it can load or run
// anything; links go to websites only, in a new tab.

import { memo, type ReactNode } from 'react';

export type Block =
  | { t: 'p' | 'quote'; text: string }
  | { t: 'head'; level: number; text: string }
  | { t: 'list'; ordered: boolean; start: number; items: { text: string; inner: Block[] }[] }
  | { t: 'code'; text: string }
  | { t: 'table'; head: string[]; rows: string[][] }
  | { t: 'line' };

const FENCE = /^\s*(```+|~~~+)/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const HEAD = /^(#{1,6})\s+(.*?)\s*#*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const DASHES = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

/** Its paragraphs, lists and so on. Also of a text that's still being
 * written: a code block without its end goes on to the end. */
export function blocks(text: string): Block[] {
  const lines = text.replace(/\r/g, '').split('\n'), out: Block[] = [];
  for (let i = 0; i < lines.length;) {
    const l = lines[i], fence = FENCE.exec(l);
    let m: RegExpExecArray | null;
    if (!l.trim()) { i++; continue; }
    if (fence) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) code.push(lines[i]);
      i++;
      out.push({ t: 'code', text: code.join('\n') });
    } else if ((m = HEAD.exec(l))) {
      out.push({ t: 'head', level: m[1].length, text: m[2] });
      i++;
    } else if (RULE.test(l)) {
      out.push({ t: 'line' });
      i++;
    } else if (l.includes('|') && DASHES.test(lines[i + 1] ?? '') && lines[i + 1].includes('-')) {
      const head = cells(l), rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cells(lines[i]));
      out.push({ t: 'table', head, rows });
    } else if (/^\s*>/.test(l)) {
      const quote: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/, ''));
      out.push({ t: 'quote', text: quote.join('\n') });
    } else if ((m = ITEM.exec(l))) {
      const ordered = /\d/.test(m[2]), indent = m[1].length, items: string[][] = [];
      for (; i < lines.length; i++) {
        const next = ITEM.exec(lines[i]);
        if (next && next[1].length <= indent + 1) {
          if (/\d/.test(next[2]) !== ordered || next[1].length < indent) break;
          items.push([next[3]]);
        } else if (/^\s{2,}\S/.test(lines[i]) || (!lines[i].trim() && /^\s{2,}\S/.test(lines[i + 1] ?? ''))) items.at(-1)!.push(lines[i].slice(Math.min(indent + 2, lines[i].search(/\S|$/))));
        // (A blank line between items.)
        else if (lines[i].trim() || !ITEM.test(lines[i + 1] ?? '')) break;
      }
      out.push({ t: 'list', ordered, start: parseInt(m[2]) || 1, items: items.map(([first, ...rest]) => ({ text: first, inner: blocks(rest.join('\n')) })) });
    } else {
      const p: string[] = [l];
      for (i++; i < lines.length && lines[i].trim() && ![FENCE, ITEM, HEAD, RULE].some((r) => r.test(lines[i])) && !/^\s*>/.test(lines[i]); i++) p.push(lines[i]);
      out.push({ t: 'p', text: p.join('\n') });
    }
  }
  return out;
}

const INLINE = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*(?=\S)([\s\S]*?\S)\*\*|(?<![\w*])[*_](?=[^\s*_])([\s\S]*?[^\s*_])[*_](?![\w*])|~~(?=\S)([\s\S]*?\S)~~|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"”’])/g;

const link = (href: string, what: ReactNode, key: number) => <a key={key} href={href} title={href} target="_blank" rel="noopener noreferrer">{what}</a>;

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    at = m.index + m[0].length;
    const [, ticks, code, strong, em, gone, label, href, bare] = m;
    out.push(ticks ? <code key={at}>{code.trim()}</code> : strong ? <strong key={at}>{inline(strong)}</strong> : em ? <em key={at}>{inline(em)}</em>
      : gone ? <s key={at}>{inline(gone)}</s> : href ? link(href, inline(label), at) : link(bare, bare, at));
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** Lines within a paragraph stay lines. */
const lines = (text: string) => text.split('\n').flatMap((l, i) => (i ? [<br key={`br${i}`} />, ...inline(l)] : inline(l))).map((n, i) => <span key={i}>{n}</span>);

function draw(b: Block, key: number): ReactNode {
  switch (b.t) {
    case 'p': return <p key={key}>{lines(b.text)}</p>;
    case 'quote': return <blockquote key={key}>{lines(b.text)}</blockquote>;
    case 'head': return b.level < 3 ? <h4 key={key}>{inline(b.text)}</h4> : <h5 key={key}>{inline(b.text)}</h5>;
    case 'line': return <hr key={key} />;
    case 'code': return <pre key={key} tabIndex={0}><code>{b.text}</code></pre>;
    case 'table': return (
      <div key={key} className="k-prose-table" tabIndex={0}><table>
        <thead><tr>{b.head.map((c, i) => <th key={i}>{inline(c)}</th>)}</tr></thead>
        <tbody>{b.rows.map((r, i) => <tr key={i}>{b.head.map((_, n) => <td key={n}>{inline(r[n] ?? '')}</td>)}</tr>)}</tbody>
      </table></div>
    );
    case 'list': {
      const items = b.items.map((x, i) => <li key={i}>{inline(x.text)}{x.inner.map(draw)}</li>);
      return b.ordered ? <ol key={key} start={b.start}>{items}</ol> : <ul key={key}>{items}</ul>;
    }
  }
}

/** Markdown's paragraphs, headings, lists, code, tables, links and emphasis.
 * Anything else in it (HTML, pictures) shows as it's written. */
export const Prose = memo(function Prose({ text }: { text: string }) {
  return <div className="k-prose">{blocks(text).map(draw)}</div>;
});
