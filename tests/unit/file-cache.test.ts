import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { expect, it } from 'vitest';
import { reconcileFileQueries } from '@/hooks/use-data';

it('drops changed and deleted paths without refetching active buffers', () => {
  const client = new QueryClient();
  for (const path of ['same', 'changed', 'editing', 'deleted'])
    client.setQueryData(['file', 'repo', path], { path, sha: 'old' });
  const key = ['file', 'repo', 'editing'];
  const observer = new QueryObserver(client, { queryKey: key, staleTime: Infinity });
  const stop = observer.subscribe(() => {});
  reconcileFileQueries(client, 'repo', {
    sha: 'tree',
    truncated: false,
    entries: [
      { path: 'same', sha: 'old' },
      { path: 'changed', sha: 'new' },
      { path: 'editing', sha: 'new' },
    ],
  });
  expect(client.getQueryData(['file', 'repo', 'same'])).toBeDefined();
  for (const path of ['changed', 'deleted']) expect(client.getQueryData(['file', 'repo', path])).toBeUndefined();
  expect(client.getQueryState(key)).toMatchObject({ isInvalidated: true, fetchStatus: 'idle', data: { sha: 'old' } });
  stop();
  client.clear();
});
