import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import { t } from '@/lib/i18n';
import { renderFencedCode } from './highlight';
import { previewSyntax } from './syntax';
import { locateTasks, type PreviewTask } from './tasks';

let hooksInstalled = false;

function installHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noreferrer noopener');
    }
    if (node.tagName === 'IMG') {
      node.setAttribute('loading', 'lazy');
      node.setAttribute('decoding', 'async');
      node.setAttribute('referrerpolicy', 'no-referrer');
    }
  });
}

export interface RenderResult {
  html: string;
  warnings: string[];
  tasks: PreviewTask[];
  diagrams: string[];
  marker: string;
}

export function renderMarkdown(markdown: string): RenderResult {
  installHooks();
  const warnings: string[] = [];
  if (/<script\b/i.test(markdown)) warnings.push(t('errors.markdown.scriptRemoved'));
  if (/<style\b/i.test(markdown)) warnings.push(t('errors.markdown.styleRemoved'));
  if (/\son[a-z]+\s*=/i.test(markdown)) warnings.push(t('errors.markdown.inlineEventRemoved'));

  // 标识只属于本次解析。文章里的 HTML 不能伪装成操作控件或图表。
  const marker = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  const tasks: PreviewTask[] = [];
  const diagrams: string[] = [];
  let taskLine = '';
  const marked = new Marked({ gfm: true }, previewSyntax, {
    renderer: {
      listitem(item) {
        if (item.task)
          taskLine =
            item.raw
              .split('\n', 1)[0]
              ?.replace(/^\s*(?:[-+*]|\d+[.)])\s+/, '')
              .trimEnd() ?? '';
        return false;
      },
      checkbox({ checked }) {
        const index = tasks.push({ line: taskLine, checked }) - 1;
        return `<span data-task-${marker}="${index}">${checked ? '☑' : '☐'}</span>`;
      },
      code({ text, lang, escaped }) {
        const fallback = renderFencedCode(text, lang, escaped);
        if (!/^mermaid(?:\s|$)/i.test(lang?.trim() ?? '')) return fallback;
        const index = diagrams.push(text) - 1;
        return `<div data-diagram-${marker}="${index}">${fallback}</div>`;
      },
    },
  });
  const raw = marked.parse(markdown, { async: false });
  locateTasks(markdown, tasks);
  const html = DOMPurify.sanitize(raw, {
    ADD_ATTR: ['target', 'rel', 'loading', 'decoding', 'referrerpolicy'],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'style', 'link', 'meta', 'base'],
  });
  return { html, warnings, tasks, diagrams, marker };
}
