import { ChevronDown, ChevronRight, RefreshCw, Search } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { confirmAction } from '@/components/confirm-toast';
import { FileCardIcon, FolderCardIcon } from '@/components/paper-icons';
import { ErrorNote, SkeletonList } from '@/components/ui';
import { useT } from '@/lib/i18n/react';
import type { TreeModel, TreeNode } from '@/lib/tree/model';
import { cn } from '@/lib/utils/cn';
import { useEditorGuard } from '@/stores/editor';
import { useUi } from '@/stores/ui';

function countFiles(node: TreeNode): number {
  if (node.type === 'file') return 1;
  return node.children.reduce((sum, child) => sum + countFiles(child), 0);
}

function initialCollapsed(nodes: TreeNode[], depth = 0): Set<string> {
  const set = new Set<string>();
  const visit = (list: TreeNode[], currentDepth: number): void => {
    for (const node of list) {
      if (node.type !== 'folder') continue;
      if (currentDepth >= 2) set.add(node.path);
      visit(node.children, currentDepth + 1);
    }
  };
  visit(nodes, depth);
  return set;
}

interface TreePanelProps {
  drawerClose?: ReactNode;
  model: TreeModel | null;
  activePath: string | null;
  isLoading: boolean;
  /** An explicit 检查更新 / cache reconcile is running. */
  refreshing: boolean;
  error: unknown;
  onRetry: () => void;
  onRefresh: () => void;
}

export function TreePanel({
  drawerClose,
  model,
  activePath,
  isLoading,
  refreshing,
  error,
  onRetry,
  onRefresh,
}: TreePanelProps) {
  const t = useT();
  const navigate = useNavigate();
  const setSidebarOpen = useUi((state) => state.setSidebarOpen);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string> | null>(null);

  const defaultCollapsed = useMemo(() => initialCollapsed(model?.nodes ?? []), [model?.nodes]);
  const effectiveCollapsed = collapsed ?? defaultCollapsed;

  const filtered = useMemo(() => {
    if (!model || !query.trim()) return null;
    const needle = query.trim().toLowerCase();
    return model.files.filter((file) => file.path.toLowerCase().includes(needle) || file.name.toLowerCase().includes(needle));
  }, [model, query]);

  const openFile = async (path: string): Promise<void> => {
    if (path !== activePath && useEditorGuard.getState().dirty) {
      // 先释放模态抽屉，确保外部的离开确认可操作。
      setSidebarOpen(false);
      const leave = await confirmAction(t('shell.leave.title'), {
        confirmLabel: t('shell.leave.confirm'),
        cancelLabel: t('shell.leave.cancel'),
        danger: true,
      });
      if (!leave) return;
    }
    navigate(`/edit?path=${encodeURIComponent(path)}`);
    setSidebarOpen(false);
  };

  const toggle = (path: string): void => {
    setCollapsed((previous) => {
      const next = new Set(previous ?? defaultCollapsed);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const renderNode = (node: TreeNode, depth: number): React.ReactNode => {
    if (node.type === 'folder') {
      const isCollapsed = effectiveCollapsed.has(node.path);
      return (
        <li key={node.path}>
          <button
            type="button"
            className="abs-tree-row"
            onClick={() => toggle(node.path)}
            aria-expanded={!isCollapsed}
            style={{ paddingLeft: `${7 + depth * 12}px` }}
          >
            {isCollapsed ? (
              <ChevronRight aria-hidden className="size-3.5 shrink-0 text-tree-caret" />
            ) : (
              <ChevronDown aria-hidden className="size-3.5 shrink-0 text-tree-caret" />
            )}
            <FolderCardIcon className="size-3.5 shrink-0 text-tree-icon" />
            <span className="truncate">{node.name}</span>
            <span className="ml-auto font-mono text-[9px] text-muted">{countFiles(node)}</span>
          </button>
          {!isCollapsed ? <ul>{node.children.map((child) => renderNode(child, depth + 1))}</ul> : null}
        </li>
      );
    }

    return (
      <li key={node.path}>
        <button
          type="button"
          className="abs-tree-row"
          data-selected={activePath === node.path ? 'true' : 'false'}
          onClick={() => void openFile(node.path)}
          title={node.path}
          style={{ paddingLeft: `${7 + depth * 12}px` }}
        >
          <FileCardIcon className="size-3.5 shrink-0 text-tree-file" />
          <span className="truncate">{node.name}</span>
        </button>
      </li>
    );
  };

  return (
    <div className="abs-paper flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-line-soft px-3 py-2.5">
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{t('shell.tree.title')}</span>
        <span className="font-mono text-[10px] text-muted">
          {model ? t('shell.tree.count', { count: model.totalMarkdown }) : '—'}
        </span>
        <button
          type="button"
          className="abs-icon-btn ml-auto size-7"
          onClick={onRefresh}
          disabled={refreshing}
          aria-busy={refreshing}
          title={refreshing ? t('shell.tree.refreshBusy') : t('shell.tree.refreshHint')}
          aria-label={t('shell.tree.refresh')}
        >
          <RefreshCw aria-hidden className={cn('size-3', refreshing && 'animate-spin')} />
        </button>
        {drawerClose}
      </div>

      <div className="p-2.5">
        <label className="relative block">
          <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
          <input
            id={drawerClose ? 'drawer-search' : 'tree-search'}
            className="abs-input h-8 pl-8 text-[11.5px]"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('shell.tree.searchPlaceholder')}
            aria-label={t('shell.tree.searchLabel')}
          />
        </label>
      </div>

      <div className="min-h-0 flex-1 overflow-auto overscroll-contain px-2 pb-2">
        {isLoading ? (
          <div className="p-2">
            <SkeletonList rows={6} />
          </div>
        ) : error ? (
          <ErrorNote error={error} onRetry={onRetry} className="m-1" />
        ) : !model || model.files.length === 0 ? (
          <p className="px-2 py-6 text-center text-[11px] leading-relaxed text-muted">
            {t('shell.tree.empty')}
            <br />
            {t('shell.tree.emptyHint')}
          </p>
        ) : filtered ? (
          filtered.length === 0 ? (
            <p className="px-2 py-6 text-center text-[11px] text-muted">{t('shell.tree.noMatch', { query })}</p>
          ) : (
            <ul className="space-y-0.5">
              {filtered.map((file) => (
                <li key={file.path}>
                  <button
                    type="button"
                    className="abs-tree-row"
                    data-selected={activePath === file.path ? 'true' : 'false'}
                    onClick={() => void openFile(file.path)}
                    title={file.path}
                  >
                    <FileCardIcon className="size-3.5 shrink-0 text-tree-file" />
                    <span className="truncate">{file.name}</span>
                    <span className="ml-auto shrink-0 font-mono text-[9px] text-muted">
                      {file.path.split('/').slice(-2, -1)[0]}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : (
          <ul className="space-y-0.5">{model.nodes.map((node) => renderNode(node, 0))}</ul>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-line-soft px-3 py-2 font-mono text-[9.5px] text-muted">
        <span>{t('shell.tree.excluded', { count: model?.excludedCount ?? 0 })}</span>
        <Link to="/settings" className="text-ink-soft underline decoration-line underline-offset-2 hover:text-sakura">
          {t('shell.tree.rules')}
        </Link>
      </div>
    </div>
  );
}
