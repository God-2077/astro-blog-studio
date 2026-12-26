import katex from 'katex';
import type { MarkedExtension } from 'marked';
import { escapeHtml } from './escape';

// 让 Marked 先识别代码，数学与注音在同一层分词，避免对公式内部再次替换。
const inlineMath = /^(?:\$(?!\$|\s)((?:\\[^\n]|[^\\$\n])+?)(?<!\s)\$(?![\d$])|\\\(((?:\\(?!\))[^\n]|[^\\\n])+?)\\\))/;
const displayMath = /^(?:\$\$((?:\\[\s\S]|[^\\$])+?)\$\$|\\\[((?:\\(?!\])[\s\S]|[^\\])+?)\\\])/;

function formula(src: string, block: boolean) {
  const match = displayMath.exec(src) ?? (block ? null : inlineMath.exec(src));
  if (!match) return;
  const text = (match[1] ?? match[2] ?? '').trim();
  if (!text) return;
  const raw = match[0];
  if (block && !/^[ \t]*(?:\n|$)/.test(src.slice(raw.length))) return;
  return {
    type: block ? 'displayFormula' : 'formula',
    raw,
    text,
    display: raw.startsWith('$$') || raw.startsWith('\\['),
  };
}

function renderFormula(text: string, displayMode: boolean) {
  return katex.renderToString(text, { displayMode, throwOnError: false, trust: false, maxSize: 20 });
}

const decorations = [
  { pattern: /^!!([^!\s](?:[^!]*[^!\s])?)!!/, tag: 'span class="md-spoiler"', close: 'span' },
  { pattern: /^\+\+([^+\s](?:[^+]*[^+\s])?)\+\+/, tag: 'ins', close: 'ins' },
  { pattern: /^==([^=\s](?:[^=]*[^=\s])?)==/, tag: 'mark', close: 'mark' },
];

export const previewSyntax: MarkedExtension = {
  extensions: [
    {
      name: 'container',
      level: 'block',
      start: (src) => src.search(/^:::/m),
      tokenizer(src) {
        const match = /^:::([a-z][\w-]*)?[ \t]*(?:\n|$)/.exec(src);
        if (match) return { type: 'container', raw: match[0], text: match[1] };
      },
      renderer({ text }) {
        return text ? `<div class="md-container md-container-${text}">` : '</div>';
      },
    },
    {
      name: 'displayFormula',
      level: 'block',
      start: (src) => src.search(/^(?:\$\$|\\\[)/m),
      tokenizer: (src) => formula(src, true),
      renderer: ({ text }) => renderFormula(text, true),
    },
    {
      name: 'formula',
      level: 'inline',
      start: (src) => src.search(/\$|\\[([]/),
      tokenizer: (src) => formula(src, false),
      renderer: ({ text, display }) => renderFormula(text, display),
    },
    {
      name: 'shoka',
      level: 'inline',
      start: (src) => src.search(/\{|!!|\+\+|==/),
      tokenizer(src) {
        const ruby = /^\{([^{}^.\n][^{}^\n]*)\^([^{}\n]+)\}/.exec(src);
        if (ruby) {
          const base = escapeHtml(ruby[1] ?? '');
          const note = ruby[2] ?? '';
          const html =
            note === '*'
              ? `<span class="md-emphasis">${base}</span>`
              : `<ruby>${base}<rt>${escapeHtml(note.replace(/^=/, ''))}</rt></ruby>`;
          return { type: 'shoka', raw: ruby[0], html };
        }
        for (const { pattern, tag, close } of decorations) {
          const match = pattern.exec(src);
          if (match) return { type: 'shoka', raw: match[0], html: `<${tag}>${escapeHtml(match[1] ?? '')}</${close}>` };
        }
      },
      renderer: ({ html }) => html,
    },
  ],
};
