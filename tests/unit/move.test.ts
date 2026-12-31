import { expect, it } from 'vitest';
import { LiveGateway } from '@/lib/github/live';

const input = { from: 'a.md', to: 'b.md', text: 'new', message: 'move', sha: 'old', branch: 'main' };
const src = { path: 'a.md', type: 'blob', sha: 'old' };
it.each([
  ['occupied', [src, { ...src, path: 'b.md' }], false],
  ['mismatch', [src], false],
  ['incomplete', [src, { type: 'blob', sha: 'other' }], false],
  ['changed', [{ ...src, sha: 'changed' }], false],
  ['missing', [], false],
  ['truncated', [src], true],
  ['safe', [src], false],
] as const)('moves only with a verified snapshot: %s', async (scenario, tree, truncated) => {
  const writes: string[] = [];
  const gateway = new LiveGateway({
    token: 'mock',
    owner: 'owner',
    name: 'repo',
    branch: 'main',
    fetchImpl: async (url, init) => {
      const path = String(url).split('/git/')[1];
      if (init?.method !== 'GET') {
        writes.push(String(path));
        if (init?.method === 'PATCH') expect(JSON.parse(String(init.body)).force).toBe(false);
        return Response.json({ sha: 'new' });
      }
      if (path === 'ref/heads/main') return Response.json({ object: { sha: 'head' } });
      if (path === 'commits/head') return Response.json({ tree: { sha: 'snapshot' } });
      expect(path).toBe('trees/snapshot?recursive=1');
      return Response.json({ tree, truncated, sha: scenario === 'mismatch' ? 'other' : 'snapshot' });
    },
  });
  if (scenario === 'safe') {
    await gateway.moveFile(input);
    expect(writes).toEqual(['trees', 'commits', 'refs/heads/main']);
  } else {
    await expect(gateway.moveFile(input)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(writes).toEqual([]);
  }
});
