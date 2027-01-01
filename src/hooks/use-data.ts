import { onlineManager, type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { contentRepoKey, contentSignature } from '@/lib/content/model';
import { useGateway } from '@/lib/gateway/context';
import { AppError, isConnectionError } from '@/lib/github/errors';
import type { FileContent, RepoInfo, TreeResult } from '@/lib/github/types';
import { buildTreeModel } from '@/lib/tree/model';
import { useContent } from '@/stores/content';

const subscribeOnline = (notify: () => void) => onlineManager.subscribe(notify);

export function useOnline() {
  return useSyncExternalStore(subscribeOnline, () => onlineManager.isOnline());
}

/** 只限制交互式读取的等待时间，提交与后台批量同步沿用原来的请求策略。 */
function readSignal(mode: 'live' | 'demo') {
  if (mode === 'demo') return undefined;
  if (!navigator.onLine) throw new AppError('NETWORK');
  return AbortSignal.timeout(10_000);
}

function useCachedArticles(enabled: boolean) {
  const { mode, repo, config } = useGateway();
  const repoKey = contentRepoKey(mode, repo, repo.defaultBranch);
  const signature = contentSignature(config);
  return useContent((state) =>
    enabled && state.cacheReady && state.repoKey === repoKey && state.signature === signature ? state.articles : null,
  );
}

export function useRepoInfo() {
  const { gateway, key, repo } = useGateway();
  return useQuery<RepoInfo>({
    queryKey: ['repo', key],
    queryFn: () => gateway.getRepo(),
    initialData: repo,
    staleTime: 60_000,
  });
}

/**
 * The HEAD tree is the only content request made on every visit. The local
 * article cache (see `stores/content`) is diffed against it, so untouched
 * repositories never re-read a single blob.
 */
export function useTree() {
  const client = useQueryClient();
  const { gateway, key, mode } = useGateway();
  return useQuery<TreeResult>({
    queryKey: ['tree', key],
    queryFn: async () => {
      const tree = await gateway.getTree(readSignal(mode));
      reconcileFileQueries(client, key, tree);
      return tree;
    },
    // 默认网络模式会无限暂停离线查询，导致无法区分「还在加载」与「应使用缓存」。
    networkMode: 'always',
    retry: false,
    refetchOnReconnect: true,
    staleTime: 30_000,
  });
}

/** 本机索引只用于展示、搜索和新稿判重，绝不能作为 HEAD 参与增量同步。 */
export function useTreeModel() {
  const tree = useTree();
  const { config, mode } = useGateway();
  const online = useOnline();
  const fromCache = mode === 'live' && (!online || isConnectionError(tree.error));
  const articles = useCachedArticles(fromCache);
  const model = useMemo(() => {
    if (!fromCache) return tree.data ? buildTreeModel(tree.data.entries, config) : null;
    if (!articles) return null;
    return buildTreeModel(
      Array.from(articles.values(), ({ file }) => ({ path: file.path, sha: file.sha })),
      config,
    );
  }, [tree.data, config, articles, fromCache]);
  return { tree, model, fromCache };
}

/** 每次进入编辑器优先读远端。离线副本只属于本次编辑，既不回填查询，也不随后台同步替换。 */
export function useFile(path: string | null) {
  const { gateway, key, mode } = useGateway();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['file', key, path],
    queryFn: () => {
      if (!path) throw new AppError('NOT_FOUND');
      return gateway.readFile(path, readSignal(mode));
    },
    enabled: Boolean(path),
    networkMode: 'always',
    retry: false,
    refetchOnReconnect: false,
    refetchOnMount: (query) => (mode === 'live' && (!navigator.onLine || query.state.error) ? 'always' : true),
    staleTime: 60_000,
  });
  const [opened, setOpened] = useState<{ data: FileContent; fromCache: boolean } | null>(null);
  const fallback = mode === 'live' && isConnectionError(query.error);
  const articles = useCachedArticles(fallback && !opened);
  // 会话内刚保存或读取的文件优先于批量缓存，保留对应的原始 SHA。
  const cached = fallback && path ? (query.data ?? articles?.get(path)?.file) : undefined;
  useEffect(() => {
    if (query.isFetching) return;
    if (query.isSuccess) {
      // 60 秒内重开会直接复用查询。若此时已经连不上 HEAD，同样提醒这是本机副本。
      const fromCache =
        mode === 'live' && !query.isFetchedAfterMount && isConnectionError(client.getQueryState(['tree', key])?.error);
      setOpened({ data: query.data, fromCache });
    } else if (cached) setOpened((current) => current ?? { data: cached, fromCache: true });
  }, [query.isFetching, query.isSuccess, query.isFetchedAfterMount, query.data, cached, mode, client, key]);

  const error = opened || (fallback && (!articles || cached)) ? null : query.error;
  return {
    data: opened?.data,
    fromCache: Boolean(opened?.fromCache),
    error,
    isLoading: Boolean(path && !opened && !error),
    isFetching: query.isFetching,
    refetch: query.refetch,
  };
}

// 保留当前编辑会话的缓冲区和基准 SHA，只在下次进入文件时读取新内容。
export function reconcileFileQueries(client: QueryClient, key: string, tree: TreeResult): void {
  const files = new Map(tree.entries.map((entry) => [entry.path, entry.sha]));
  for (const [queryKey, data] of client.getQueriesData<FileContent>({ queryKey: ['file', key] })) {
    if (!data) continue;
    const sha = files.get(data.path);
    if (sha === data.sha || (!sha && tree.truncated)) continue;
    const filter = { queryKey, exact: true };
    client.removeQueries({ ...filter, type: 'inactive' });
    void client.invalidateQueries({ ...filter, refetchType: 'none' });
  }
}
