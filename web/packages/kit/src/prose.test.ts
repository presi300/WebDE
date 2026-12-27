import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { blocks, Prose } from './prose';

const html = (text: string) => renderToStaticMarkup(createElement(Prose, { text })).replace(/<\/?span>/g, '').replace(/^<div class="k-prose">|<\/div>$/g, '');

describe('Prose', () => {
  it('draws what assistants write', () => {
    expect(html('The sum is **898**, in `D5`.')).toBe('<p>The sum is <strong>898</strong>, in <code>D5</code>.</p>');
    expect(html('# Done\n- one\n  - inner\n- *two*\n\n3. three')).toBe('<h4>Done</h4><ul><li>one<ul><li>inner</li></ul></li><li><em>two</em></li></ul><ol start="3"><li>three</li></ol>');
    expect(html('| a | b |\n|---|--:|\n| 1 | 2 |')).toContain('<tr><td>1</td><td>2</td></tr>');
    expect(blocks('```sh\nls -l | wc\n# not a heading')).toEqual([{ t: 'code', text: 'ls -l | wc\n# not a heading' }]);
  });

  it('leaves names and sums alone', () => {
    expect(html('my_file_name and 2 * 3 * 4')).toBe('<p>my_file_name and 2 * 3 * 4</p>');
  });

  it('is never HTML, and links only to websites', () => {
    expect(html('<img src=x onerror=alert(1)>')).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>');
    expect(html('[x](javascript:alert(1))')).not.toContain('<a');
    expect(html('![x](https://a.example/?secret)')).not.toContain('<img');
    expect(html('See https://a.example/b.')).toBe('<p>See <a href="https://a.example/b" title="https://a.example/b" target="_blank" rel="noopener noreferrer">https://a.example/b</a>.</p>');
  });

  it('is quick with a long text', () => {
    const at = performance.now();
    blocks('*_`[('.repeat(20_000));
    html(`${'**a '.repeat(3000)}`);
    expect(performance.now() - at).toBeLessThan(2000);
  });
});
