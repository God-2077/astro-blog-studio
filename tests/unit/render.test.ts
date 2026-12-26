// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '@/lib/markdown/render';

describe('markdown preview', () => {
  it('renders GFM and sanitizes dangerous HTML', () => {
    const { html } = renderMarkdown(
      '## 标题\n\n**粗体**\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1))',
    );
    expect(html).toContain('<h2');
    expect(html).toContain('<strong>粗体</strong>');
    expect(html).toContain('<table>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('javascript:');
  });

  it('renders shoka inline syntax', () => {
    const { html } = renderMarkdown('!!剧透!!\n\n++插入++\n\n==高亮==\n\n{漢字^かんじ}');
    expect(html).toContain('md-spoiler');
    expect(html).toContain('<ins>');
    expect(html).toContain('<mark>');
    expect(html).toContain('<ruby>');
  });

  it('renders a ::: container', () => {
    const { html } = renderMarkdown(':::info\nhello\n:::\n');
    expect(html).toContain('md-container');
    expect(html).toContain('hello');
  });

  it('adds safe link attributes and image referrer policy', () => {
    const { html } = renderMarkdown('[link](https://example.com)\n\n![alt](https://example.com/a.png)');
    expect(html).toContain('rel="noreferrer noopener"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('referrerpolicy="no-referrer"');
  });

  it('does not execute code inside fenced blocks', () => {
    const { html } = renderMarkdown('```\n!!not a spoiler!!\n```\n');
    expect(html).toContain('not a spoiler');
    expect(html).not.toContain('md-spoiler');
    expect(html).not.toContain('tok-');
  });

  it('highlights fenced code without treating strings as comments', () => {
    const { html } = renderMarkdown('```ts\nconst answer = "// not a comment";\nconst ok = true;\n```');
    expect(html).toContain('class="language-ts"');
    expect(html).toContain('tok-keyword');
    expect(html).toContain('tok-string');
    expect(html).toContain('tok-literal');
    expect(html).not.toContain('tok-comment');
  });

  it('highlights shell comments and strings separately', () => {
    const { html } = renderMarkdown('```sh\necho "# not a comment"\n# real comment\n```');
    expect(html).toContain('tok-builtin');
    expect(html).toContain('tok-string');
    expect(html).toContain('tok-comment');
  });

  it('escapes markup inside fenced code before wrapping tokens', () => {
    const { html } = renderMarkdown('```html\n<img src=x onerror=alert(1)>\n```');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
    expect(html).toContain('tok-tag');
    expect(html).toContain('tok-attr');
  });

  it('falls back to plain text for unknown languages', () => {
    const { html } = renderMarkdown('```unregistered\ngraph TD\n```');
    expect(html).toContain('class="language-unregistered"');
    expect(html).toContain('graph TD');
    expect(html).not.toContain('tok-');
  });

  it('renders both pairs of KaTeX delimiters without changing Shoka annotations', () => {
    const { html } = renderMarkdown(
      ['中文 $x^2$和 \\(x^2\\) 以及 {漢字^かんじ}', '$$', '\\frac{x^2}{y}', '$$', '\\[\\frac{x^2}{y}\\]'].join('\n'),
    );
    const root = document.createElement('div');
    root.innerHTML = html;
    expect(root.querySelectorAll('.katex')).toHaveLength(4);
    expect(root.querySelectorAll('.katex-display mfrac')).toHaveLength(2);
    expect(root.querySelectorAll('ruby')).toHaveLength(1);
    expect(root.textContent).not.toContain('<ruby>');
  });

  it('leaves prices and math examples alone, and recovers after incomplete formulas', () => {
    const source = ['cost $5 or $10', '`$x$`', '~~~ts', '\\[x\\]', '~~~', '$$', 'unfinished', '- [x] visible'].join('\n');
    const { html, tasks } = renderMarkdown(source);
    expect(html).not.toContain('class="katex"');
    expect(html).toContain('cost $5 or $10');
    expect(html).toContain('<code>$x$</code>');
    expect(tasks[0]?.offset).toBe(source.indexOf('[x]') + 1);
  });

  it('keeps the original positions of repeated, quoted and nested task items', () => {
    const source = ['- [ ] 同名', '  - [x] 同名', '> - [X] 同名', '', '~~~css', '- [ ] 同名', '~~~', '1. [ ] 同名'].join('\n');
    const { html, tasks } = renderMarkdown(source);
    expect(tasks.map((task) => task.checked)).toEqual([false, true, true, false]);
    expect(tasks.map((task) => task.offset)).toEqual([
      source.indexOf('[ ]') + 1,
      source.indexOf('[x]') + 1,
      source.indexOf('[X]') + 1,
      source.lastIndexOf('[ ]') + 1,
    ]);
    expect(html).toContain('☑');
    expect(html).toContain('☐');
  });

  it('only enables parsed placeholders and keeps Mermaid source for fallback', () => {
    const { html, tasks, diagrams, marker } = renderMarkdown(
      [
        '<input type="checkbox" checked><span data-task-fake="1">x</span>',
        '<pre><code class="language-mermaid">fake</code></pre>',
        '',
        '~~~mermaid',
        'graph LR',
        'A --> B',
        '~~~',
      ].join('\n'),
    );
    expect(html).not.toContain('<input');
    expect(tasks).toEqual([]);
    expect(diagrams).toEqual(['graph LR\nA --> B']);
    expect(html).toContain(`data-diagram-${marker}`);
    expect(html).toContain('A --&gt; B');
  });
});
