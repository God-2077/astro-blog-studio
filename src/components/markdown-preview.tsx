import { isolateHistory, redo, undo } from '@codemirror/commands';
import * as Dialog from '@radix-ui/react-dialog';
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { Maximize2, Minimize2 } from 'lucide-react';
import { memo, type RefObject, useLayoutEffect, useMemo, useRef } from 'react';
import { useResolvedTheme } from '@/components/theme-provider';
import { useT } from '@/lib/i18n/react';
import { type RenderResult, renderMarkdown } from '@/lib/markdown/render';

interface PreviewProps {
  body: string;
  editor: RefObject<ReactCodeMirrorRef | null>;
  buffer: string;
  embedded: boolean;
  saving: boolean;
  full: boolean;
  setFull: (open: boolean) => void;
  afterClose: (event: Event) => void;
}

interface BodyProps extends Pick<PreviewProps, 'body' | 'buffer' | 'editor' | 'saving'> {
  rendered: RenderResult;
  scroll: RefObject<number>;
  images: Map<string, string>;
  night: boolean;
}

const PreviewBody = memo(function PreviewBody({ rendered, editor, buffer, body, saving, scroll, images, night }: BodyProps) {
  const root = useRef<HTMLDivElement>(null);
  const markup = useMemo(() => ({ __html: rendered.html }), [rendered]);
  const focused = useRef<number | null>(null);
  const t = useT();

  useLayoutEffect(() => {
    const container = root.current;
    if (!container) return;
    const field = `data-task-${rendered.marker}`;
    for (const element of container.querySelectorAll<HTMLElement>(`span[${field}]`)) {
      const index = Number(element.getAttribute(field));
      const task = rendered.tasks[index];
      if (!task) continue;
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = task.checked;
      checkbox.disabled = task.offset === undefined || saving;
      checkbox.className = 'abs-task-check';
      checkbox.setAttribute('aria-label', task.line.slice(3).trim() || t('editor.preview.task', { index: index + 1 }));
      checkbox.onchange = () => {
        const view = editor.current?.view;
        const pos = buffer.length - body.length + (task.offset ?? -1);
        // 源文件比正文多出 YAML 前缀。只改中间一个字符，并拒绝来自旧预览的操作。
        if (
          !view ||
          saving ||
          task.offset === undefined ||
          view.state.doc.toString() !== buffer ||
          buffer.slice(pos - 1, pos + 2) !== task.line.slice(0, 3)
        ) {
          checkbox.checked = task.checked;
          return;
        }
        focused.current = index;
        view.dispatch({
          changes: { from: pos, to: pos + 1, insert: task.checked ? ' ' : 'x' },
          annotations: isolateHistory.of('full'),
        });
      };
      element.closest('li')?.classList.add('abs-task-item');
      element.replaceChildren(checkbox);
      checkbox.onkeydown = (event) => {
        const view = editor.current?.view;
        if (!view || saving || event.altKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
        event.preventDefault();
        focused.current = index;
        if (!(event.shiftKey ? redo : undo)(view)) focused.current = null;
      };
      if (focused.current === index) checkbox.focus({ preventScroll: true });
    }
    focused.current = null;
    if (container.parentElement) container.parentElement.scrollTop = scroll.current;
  }, [rendered, editor, buffer, body, saving, scroll, t]);

  useLayoutEffect(() => {
    const container = root.current;
    if (!container || !rendered.diagrams.length) {
      images.clear();
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const field = `data-diagram-${rendered.marker}`;
    const active = new Set(rendered.diagrams);
    for (const source of images.keys()) if (!active.has(source)) images.delete(source);
    const show = (node: HTMLElement, url: string) => {
      const img = document.createElement('img');
      img.className = 'abs-diagram';
      img.alt = t('editor.preview.diagram');
      img.src = url;
      node.replaceChildren(img);
    };
    const pending: { node: HTMLElement; source: string }[] = [];
    for (const node of container.querySelectorAll<HTMLElement>(`div[${field}]`)) {
      const source = rendered.diagrams[Number(node.getAttribute(field))];
      if (source === undefined) continue;
      const cached = images.get(source);
      if (cached) show(node, cached);
      else pending.push({ node, source });
    }
    if (!pending.length) return;
    const timer = window.setTimeout(async () => {
      for (const { node, source } of pending) {
        if (signal.aborted) return;
        let url: string | null;
        try {
          const { renderDiagram } = await import('@/lib/markdown/diagram');
          url = images.get(source) ?? (await renderDiagram(source, night, signal));
        } catch {
          url = null;
        }
        if (signal.aborted || !node.isConnected) return;
        if (!url) {
          const note = document.createElement('p');
          note.className = 'text-warning';
          note.textContent = t('editor.preview.diagramError');
          node.prepend(note);
          continue;
        }
        images.set(source, url);
        show(node, url);
      }
    }, 160);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [rendered, night, images, t]);

  return (
    <div
      className="abs-preview-scroll min-h-0 flex-1 overflow-auto p-4"
      onScroll={(event) => {
        scroll.current = event.currentTarget.scrollTop;
      }}
    >
      <div ref={root} className="abs-preview" dangerouslySetInnerHTML={markup} />
    </div>
  );
});

export function MarkdownPreview({ embedded, full, setFull, afterClose, ...props }: PreviewProps) {
  const t = useT();
  const night = useResolvedTheme() === 'night';
  const scroll = useRef(0);
  const rendered = useMemo(() => renderMarkdown(props.body), [props.body]);
  const dayImages = useRef(new Map<string, string>());
  const nightImages = useRef(new Map<string, string>());
  const content = (
    <PreviewBody
      {...props}
      rendered={rendered}
      scroll={scroll}
      images={night ? nightImages.current : dayImages.current}
      night={night}
    />
  );
  const notice = rendered.warnings.length ? (
    <p className="border-b border-line-soft bg-butter/50 px-3 py-1.5 text-[9.5px] leading-relaxed text-warning">
      {rendered.warnings.join(' · ')}
    </p>
  ) : null;
  return (
    <Dialog.Root open={full} onOpenChange={setFull}>
      <aside
        className={
          embedded
            ? 'flex h-[520px] min-w-0 flex-col'
            : 'abs-paper flex max-h-[calc(100dvh-96px)] min-h-0 min-w-0 flex-col overflow-hidden xl:sticky xl:top-[76px] xl:self-start'
        }
      >
        <div className="flex items-center justify-between gap-2 border-b border-line-soft px-3 py-2">
          <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted">{t('editor.preview.live')}</span>
          <span className="ml-auto flex items-center gap-1 font-mono text-[9px] text-success">
            <span className="size-1.5 rounded-full bg-success" />
            {rendered.warnings.length
              ? t('editor.preview.warnings', { count: rendered.warnings.length })
              : t('editor.preview.ok')}
          </span>
          <Dialog.Trigger asChild>
            <button
              type="button"
              className="abs-icon-btn"
              title={t('editor.preview.expand')}
              aria-label={t('editor.preview.expand')}
            >
              <Maximize2 aria-hidden className="size-4" />
            </button>
          </Dialog.Trigger>
        </div>
        {notice}
        {full ? null : content}
      </aside>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-paper" />
        <Dialog.Content
          data-abs-preview-full=""
          aria-describedby={undefined}
          className="abs-preview-full fixed inset-0 z-50 flex flex-col bg-paper outline-none"
          onCloseAutoFocus={afterClose}
        >
          <div className="flex items-center justify-between border-b border-line-soft px-4 py-2">
            <Dialog.Title className="font-display text-sm font-bold">{t('editor.preview.tab')}</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="abs-btn abs-btn-ghost text-xs">
                <Minimize2 aria-hidden className="size-4" />
                {t('editor.preview.collapse')}
              </button>
            </Dialog.Close>
          </div>
          {notice}
          {content}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
