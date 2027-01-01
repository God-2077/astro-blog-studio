import { expect, it } from 'vitest';
import { LiveGateway } from '@/lib/github/live';
import { MoveConflict } from '@/lib/github/move';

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

function mockMove() {
  const state = {
    head: 'head',
    tree: 'tree',
    source: 'old',
    target: 'occupied',
    advance: false,
    truncated: false,
    patchStatus: 200,
  };
  const writes: string[] = [];
  const gateway = new LiveGateway({
    token: 'mock',
    owner: 'owner',
    name: 'repo',
    branch: 'main',
    fetchImpl: async (url, init) => {
      const path = String(url).split('/git/')[1];
      if (init?.method === 'GET') {
        if (path === 'ref/heads/main') return Response.json({ object: { sha: state.head } });
        if (path === `commits/${state.head}`) return Response.json({ tree: { sha: state.tree } });
        expect(path).toBe(`trees/${state.tree}?recursive=1`);
        return Response.json({
          sha: state.tree,
          truncated: state.truncated,
          tree: [{ ...src, sha: state.source }, ...(state.target ? [{ ...src, path: 'b.md', sha: state.target }] : [])],
        });
      }
      const body = JSON.parse(String(init?.body));
      writes.push(String(path));
      if (path === 'trees') {
        expect(body.base_tree).toBe(state.tree);
        expect(body.tree).toMatchObject([
          { path: 'b.md', content: 'new' },
          { path: 'a.md', sha: null },
        ]);
      }
      if (path === 'commits') {
        expect(body.parents).toEqual([state.head]);
        if (state.advance) state.head = 'another';
      }
      if (init?.method === 'PATCH') {
        expect(body.force).toBe(false);
        return Response.json({ message: 'non-fast-forward' }, { status: state.patchStatus });
      }
      return Response.json({ sha: 'result' });
    },
  });
  return { state, writes, gateway };
}
async function conflictFor(gateway: LiveGateway) {
  try {
    await gateway.moveFile(input);
  } catch (error) {
    if (error instanceof MoveConflict) return error;
    throw error;
  }
  throw new Error('Expected a conflict');
}
it.each([
  ['old', 'occupied'],
  ['changed', ''],
  ['changed', 'occupied'],
])('requires confirmation for source %s and target %s', async (source, target) => {
  const { gateway, state, writes } = mockMove();
  Object.assign(state, { source, target });
  const error = await conflictFor(gateway);
  expect(error.sourceChanged).toBe(source !== 'old');
  expect(error.snapshot.target).toBe(target || null);
  expect(writes).toEqual([]);
  await gateway.moveFile(input, error);
  expect(writes).toEqual(['trees', 'commits', 'refs/heads/main']);
});
it.each(['head', 'tree', 'source', 'target', 'disappeared', 'truncated', 'edited', 'renamed'] as const)(
  'rejects stale move approval: %s',
  async (change) => {
    const { gateway, state, writes } = mockMove();
    const error = await conflictFor(gateway);
    const retry = { ...input };
    if (change === 'disappeared') state.target = '';
    else if (change === 'truncated') state.truncated = true;
    else if (change === 'edited') retry.text = 'different';
    else if (change === 'renamed') retry.to = 'other.md';
    else state[change] = 'new-value';
    await expect(gateway.moveFile(retry, error)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(writes).toEqual([]);
  },
);
it('does not patch a ref that changed while preparing the commit', async () => {
  const { gateway, state, writes } = mockMove();
  const error = await conflictFor(gateway);
  state.advance = true;
  await expect(gateway.moveFile(input, error)).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(writes).toEqual(['trees', 'commits']);
});
it('never retries a rejected ref update with force', async () => {
  const { gateway, state, writes } = mockMove();
  const error = await conflictFor(gateway);
  state.patchStatus = 422;
  await expect(gateway.moveFile(input, error)).rejects.toMatchObject({ code: 'CONFLICT', status: 422 });
  expect(writes).toEqual(['trees', 'commits', 'refs/heads/main']);
});

it('checks final UTF-8 bytes before save and move, including BOM and line endings', async () => {
  const paths: string[] = [];
  const gateway = new LiveGateway({
    token: 'mock',
    owner: 'owner',
    name: 'repo',
    branch: 'main',
    fetchImpl: async (url) => {
      paths.push(String(url));
      return Response.json({ commit: { sha: 'commit' }, content: { sha: 'new' } });
    },
  });
  const text = `\ufeff${'稿'.repeat(299998)}a\r\n`;
  expect(new TextEncoder().encode(text)).toHaveLength(900000);
  const write = { ...input, path: input.from, text };
  await gateway.writeFile(write);
  await expect(gateway.writeFile({ ...write, text: `${text}a` })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  await expect(gateway.moveFile({ ...input, text: `${text}🌸` })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  expect(paths).toHaveLength(1);
});
