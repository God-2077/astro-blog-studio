import { expect, type Page, type Route, test } from '@playwright/test';
import { readDownloadedJson } from './download';

const password = process.env.E2E_PASSWORD ?? 'studio-e2e-password';
const repoA = 'mock-owner/repo-a';
const repoB = 'mock-owner/repo-b';
const repoRoot = 'mock-owner/repo-root';

type MockFile = { path: string; sha: string; text: string };

const files: Record<string, MockFile[]> = {
  [repoA]: [
    {
      path: 'src/content/blog/a.md',
      sha: 'blob-a',
      text: "---\ntitle: 'A 文章'\ndate: '2026-01-01'\n---\n仓库 A 的正文\n",
    },
    {
      path: 'src/notes/plain.txt',
      sha: 'blob-plain',
      text: "---\ntitle: 'not frontmatter'\n---\n\nplain body\n",
    },
  ],
  [repoB]: [
    {
      path: 'content-b/blog/b.md',
      sha: 'blob-b',
      text: "---\ntitle: 'B 文章'\ndate: '2026-01-02'\n---\n仓库 B 的正文\n",
    },
  ],
  // Root-level article plus folders: with rootDir '/' the tree must keep the
  // blog post that sits directly in the repository root.
  [repoRoot]: [
    { path: 'empty.md', sha: 'blob-empty', text: '' },
    {
      path: 'abc.md',
      sha: 'blob-root',
      text: "---\ntitle: '根目录笔记'\ndate: '2026-01-03'\n---\n根目录正文\n",
    },
    {
      path: 'notes/deep/x.md',
      sha: 'blob-note',
      text: "---\ntitle: '深层笔记'\ndate: '2026-01-04'\n---\n深层正文\n",
    },
    {
      path: 'src/legacy/y.md',
      sha: 'blob-legacy',
      text: "---\ntitle: '旧稿'\ndate: '2026-01-05'\n---\n旧稿正文\n",
    },
  ],
};

interface RepoMockState {
  patA: string;
  patB: string;
  authSeen: Map<string, Set<string>>;
  graphqlCalls: Map<string, number>;
}

async function answerConfirm(page: Page, label: string): Promise<void> {
  const confirm = page.locator('[data-abs-confirm]').last();
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: label }).click();
  await expect(confirm).toBeHidden();
}

function apiHeaders(): Record<string, string> {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'authorization, x-github-api-version, content-type, accept',
    'access-control-expose-headers': 'x-ratelimit-limit, x-ratelimit-remaining, x-ratelimit-reset',
    'content-type': 'application/json',
  };
}

function noteAuth(state: RepoMockState, slug: string, authorization: string): void {
  const seen = state.authSeen.get(slug) ?? new Set<string>();
  seen.add(authorization);
  state.authSeen.set(slug, seen);
}

function installGitHubMock(state: RepoMockState) {
  return async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: apiHeaders() });
      return;
    }
    const url = new URL(request.url());

    if (url.pathname === '/graphql') {
      let variables: Record<string, string> = {};
      try {
        const body = request.postDataJSON() as { variables?: Record<string, string> };
        variables = body.variables ?? {};
      } catch {
        // Malformed GraphQL bodies simply produce no files.
      }
      const slug = `${variables.owner ?? ''}/${variables.name ?? ''}`;
      noteAuth(state, slug, request.headers().authorization ?? '');
      state.graphqlCalls.set(slug, (state.graphqlCalls.get(slug) ?? 0) + 1);
      const repoFiles = files[slug] ?? [];
      const repository: Record<string, { oid: string; byteSize: number; text: string } | null> = {};
      for (const [key, expression] of Object.entries(variables)) {
        const alias = /^e(\d+)$/.exec(key);
        if (!alias) continue;
        const path = expression.slice(expression.indexOf(':') + 1);
        const file = repoFiles.find((entry) => entry.path === path);
        repository[`f${alias[1]}`] = file ? { oid: file.sha, byteSize: Buffer.byteLength(file.text), text: file.text } : null;
      }
      await route.fulfill({
        status: 200,
        headers: apiHeaders(),
        body: JSON.stringify({ data: { repository } }),
      });
      return;
    }

    const match = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url.pathname);
    if (!match) {
      await route.fulfill({ status: 404, headers: apiHeaders(), body: JSON.stringify({ message: 'Not Found' }) });
      return;
    }
    const [, owner = '', name = '', rest = ''] = match;
    const slug = `${owner}/${name}`;
    noteAuth(state, slug, request.headers().authorization ?? '');

    if (!rest) {
      await route.fulfill({
        status: 200,
        headers: apiHeaders(),
        body: JSON.stringify({
          default_branch: 'main',
          private: true,
          permissions: { push: true },
          html_url: `https://github.com/${slug}`,
        }),
      });
      return;
    }
    if (rest.startsWith('/git/trees/')) {
      const repoFiles = files[slug] ?? [];
      await route.fulfill({
        status: 200,
        headers: apiHeaders(),
        body: JSON.stringify({
          sha: `tree-${name}`,
          tree: repoFiles.map((file) => ({ path: file.path, type: 'blob', sha: file.sha, size: Buffer.byteLength(file.text) })),
          truncated: false,
        }),
      });
      return;
    }
    if (
      rest === '/commits' &&
      url.searchParams.get('path') === 'src/content/blog/a.md' &&
      url.searchParams.get('sha') === 'main'
    ) {
      await route.fulfill({ headers: apiHeaders(), json: [{ commit: { committer: { date: '2025-03-05T12:34:56Z' } } }] });
      return;
    }
    if (rest.startsWith('/contents/')) {
      const path = decodeURIComponent(rest.slice('/contents/'.length));
      const file = (files[slug] ?? []).find((entry) => entry.path === path);
      if (!file) {
        await route.fulfill({ status: 404, headers: apiHeaders(), body: JSON.stringify({ message: 'Not Found' }) });
        return;
      }
      await route.fulfill({
        status: 200,
        headers: apiHeaders(),
        body: JSON.stringify({
          type: 'file',
          encoding: 'base64',
          size: Buffer.byteLength(file.text),
          name: file.path.split('/').pop() ?? file.path,
          path: file.path,
          sha: file.sha,
          content: Buffer.from(file.text, 'utf8').toString('base64'),
        }),
      });
      return;
    }
    await route.fulfill({ status: 404, headers: apiHeaders(), body: JSON.stringify({ message: 'Not Found' }) });
  };
}

test.describe('multiple repositories (mocked GitHub)', () => {
  test('uses each repository PAT, keeps caches separate, and does not re-read after switching back', async ({ page }) => {
    const state: RepoMockState = {
      patA: 'pat-a',
      patB: 'pat-b',
      authSeen: new Map(),
      graphqlCalls: new Map(),
    };
    await page.route('https://api.github.com/**', installGitHubMock(state));

    await page.goto('/');
    await expect(page).toHaveURL(/#\/setup/, { timeout: 30_000 });

    await page.locator('input[placeholder="github_pat_…"]').fill(state.patA);
    await page.locator('input[placeholder*="God-2077"]').fill(repoA);
    await page.getByRole('radio', { name: '密码', exact: true }).check();
    await page.locator('input[placeholder="设置一个密码"]').fill(password);
    await page.getByRole('button', { name: /连接仓库/ }).click();
    await expect(page.getByText('今天写点什么？')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('A 文章')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => state.graphqlCalls.get(repoA) ?? 0).toBe(1);

    await page.locator('.abs-topbar').getByRole('link', { name: '设置', exact: true }).click();
    await expect(page.locator('section.abs-paper').filter({ hasText: '独立 PAT' })).toHaveCount(1);

    const rootDirInput = (): ReturnType<typeof page.locator> =>
      page.locator('label.abs-field').filter({ hasText: '根目录' }).locator('input');
    const createInput = (): ReturnType<typeof page.locator> =>
      page.locator('label.abs-field').filter({ hasText: 'create' }).locator('input');

    // Repository A keeps rootDir=src (so its article cache stays valid) but gets
    // a distinctive commit template.
    await createInput().fill('a: {title}');
    await page.getByRole('button', { name: '保存设置' }).click();
    await expect(page.getByText('设置已保存').last()).toBeVisible();

    // Add repository B with its own PAT and content root.
    await page.getByRole('button', { name: '添加仓库' }).click();
    const addDialog = page.getByRole('dialog');
    await addDialog.getByRole('textbox', { name: /^仓库 / }).fill(repoB);
    await addDialog.locator('input[type="password"]').fill(state.patB);
    await addDialog.getByRole('textbox', { name: /^根目录 / }).fill('content-b');
    await addDialog.getByRole('button', { name: '校验并添加' }).click();
    await expect(page.getByText('已添加并切换仓库')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.abs-topbar')).toContainText(repoB);
    await expect(rootDirInput()).toHaveValue('content-b');
    // B starts from A's stored commit template; make it distinct.
    await expect(createInput()).toHaveValue('a: {title}');
    await createInput().fill('b: {title}');
    await page.getByRole('button', { name: '保存设置' }).click();
    await expect(page.getByText('设置已保存').last()).toBeVisible();
    await expect.poll(() => state.graphqlCalls.get(repoB) ?? 0).toBe(1);

    // Switch back to A and confirm its configuration, not B's.
    const repoSection = page.locator('section.abs-paper').filter({ hasText: '独立 PAT' });
    const rowA = repoSection.locator('li').filter({ hasText: 'repo-a' });
    await rowA.getByRole('button', { name: '切换' }).click();
    await expect(page.locator('.abs-topbar')).toContainText(repoA);
    await expect(rootDirInput()).toHaveValue('src');
    await expect(createInput()).toHaveValue('a: {title}');

    // The dashboard is served from A's encrypted cache; no second GraphQL read.
    await page.locator('.abs-brand').press('Enter');
    await expect(page.getByText('A 文章')).toBeVisible({ timeout: 30_000 });
    // The title can appear from IndexedDB before the HEAD reconciliation
    // settles; give the unchanged path time to finish before asserting reads.
    await page.waitForTimeout(300);
    expect(state.graphqlCalls.get(repoA)).toBe(1);
    expect(state.graphqlCalls.get(repoB)).toBe(1);

    // The tree requests prove each repository used its own PAT.
    const authA = state.authSeen.get(repoA) ?? new Set<string>();
    const authB = state.authSeen.get(repoB) ?? new Set<string>();
    expect(authA.has(`token ${state.patA}`)).toBe(true);
    expect(authB.has(`token ${state.patB}`)).toBe(true);
    expect(authA.has(`token ${state.patB}`)).toBe(false);
    expect(authB.has(`token ${state.patA}`)).toBe(false);

    // Locking clears all PATs from memory; one password unlock restores both.
    await page.locator('.abs-topbar').getByRole('button', { name: '锁定', exact: true }).click();
    await expect(page).toHaveURL(/#\/unlock/, { timeout: 15_000 });
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole('button', { name: /揭开封印/ }).click();
    await expect(page.getByText('今天写点什么？')).toBeVisible({ timeout: 30_000 });

    await page.locator('.abs-topbar').getByRole('link', { name: '设置', exact: true }).click();
    const rowB = page.locator('section.abs-paper').filter({ hasText: '独立 PAT' }).locator('li').filter({ hasText: 'repo-b' });
    await rowB.getByRole('button', { name: '切换' }).click();
    await expect(page.locator('.abs-topbar')).toContainText(repoB);
    await expect(rootDirInput()).toHaveValue('content-b');
    await expect(createInput()).toHaveValue('b: {title}');
    expect((state.authSeen.get(repoB) ?? new Set<string>()).has(`token ${state.patB}`)).toBe(true);

    // Updating the token re-encrypts it and makes the next request use it.
    const newPatB = 'pat-b-updated';
    await rowB.getByRole('button', { name: '更新令牌' }).click();
    const tokenDialog = page.getByRole('dialog');
    await tokenDialog.locator('input[type="password"]').fill(newPatB);
    await tokenDialog.getByRole('button', { name: '校验并更新' }).click();
    await expect(page.getByText(/已更新 mock-owner\/repo-b 的令牌/)).toBeVisible();
    await expect
      .poll(() => [...(state.authSeen.get(repoB) ?? new Set<string>())].some((value) => value.includes(newPatB)))
      .toBe(true);

    // 导出全部已保存仓库及其 PAT；活动仓库 B 与非活动仓库 A 的配置不能串位，
    // 密码错误时也不能产生下载。
    let downloads = 0;
    page.on('download', () => {
      downloads += 1;
    });
    await page.getByRole('button', { name: '导出配置', exact: true }).click();
    const exportDialog = page.getByRole('dialog');
    await expect(exportDialog.getByText('文件包含明文 PAT', { exact: true })).toBeVisible();
    await expect(exportDialog.getByText('2 个仓库 · 2 个 PAT', { exact: true })).toBeVisible();
    await exportDialog.getByRole('button', { name: '继续导出' }).click();
    await expect(exportDialog.getByRole('heading', { name: '确认密码' })).toBeVisible();

    const passwordInput = exportDialog.locator('input[type="password"]');
    await passwordInput.fill('wrong password');
    await exportDialog.getByRole('button', { name: '验证并导出' }).click();
    await expect(exportDialog.getByRole('alert')).toContainText('密码错误');
    expect(downloads).toBe(0);

    await passwordInput.fill(password);
    const downloadPromise = page.waitForEvent('download');
    await exportDialog.getByRole('button', { name: '验证并导出' }).click();
    const download = await downloadPromise;
    const exported = await readDownloadedJson<{
      format: string;
      version: number;
      source: string;
      tokens: Record<string, string>;
      settings: {
        content: { rootDir: string };
        commit: { create: string };
        repos: Array<{ content: { rootDir: string }; commit: { create: string } }>;
        frontmatter: { fields: unknown[] };
        appearance: Record<string, unknown>;
      };
    }>(download);

    expect(exported.format).toBe('astro-blog-studio/config-export');
    expect(exported.version).toBe(1);
    expect(exported.source).toBe('live');
    expect(exported.tokens).toEqual({ [repoA]: state.patA, [repoB]: newPatB });
    expect(exported.settings.content.rootDir).toBe('content-b');
    expect(exported.settings.commit.create).toBe('b: {title}');
    expect(exported.settings.repos).toHaveLength(1);
    expect(exported.settings.repos[0]?.content.rootDir).toBe('src');
    expect(exported.settings.repos[0]?.commit.create).toBe('a: {title}');
    expect(Array.isArray(exported.settings.frontmatter.fields)).toBe(true);
    expect(Object.keys(exported.settings.appearance).length).toBeGreaterThan(0);

    // The download carries plaintext PATs, but the browser store must not.
    const stored = await page.evaluate(() => JSON.stringify(localStorage));
    expect(stored).not.toContain(state.patA);
    expect(stored).not.toContain(newPatB);
    await expect(exportDialog).toBeHidden();
    await expect(page.getByText('配置已导出', { exact: true })).toBeVisible();

    // 导入整体替换配置与 PAT：改掉活动 B 的提交模板和两个仓库的 PAT，
    // 再切到非活动 A，确认导入的仓库档案与令牌都已经生效。
    const importedPatA = 'pat-a-imported';
    const importedPatB = 'pat-b-imported';
    const imported = structuredClone(exported);
    imported.settings.commit.create = 'imported: {title}';
    const importedInactive = imported.settings.repos[0];
    if (!importedInactive) throw new Error('expected an inactive repository in the export');
    importedInactive.commit.create = 'imported-a: {title}';
    imported.tokens[repoA] = importedPatA;
    imported.tokens[repoB] = importedPatB;

    const transfer = page.locator('section.abs-paper').filter({ hasText: '配置导入与导出' });
    await transfer.locator('input[type="file"]').setInputFiles({
      name: 'config.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(imported)),
    });
    await answerConfirm(page, '导入并替换');
    await expect(page.getByText('配置已导入', { exact: true })).toBeVisible();
    await expect(rootDirInput()).toHaveValue('content-b');
    await expect(createInput()).toHaveValue('imported: {title}');

    await rowA.getByRole('button', { name: '切换' }).click();
    await expect(page.locator('.abs-topbar')).toContainText(repoA);
    await expect(createInput()).toHaveValue('imported-a: {title}');
    await page.locator('.abs-brand').press('Enter');
    await expect(page.getByText('A 文章')).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(() => [...(state.authSeen.get(repoA) ?? new Set<string>())].some((value) => value.includes(importedPatA)))
      .toBe(true);

    await page.locator('.abs-topbar').getByRole('link', { name: '设置', exact: true }).click();
    await rowB.getByRole('button', { name: '切换' }).click();
    await expect(page.locator('.abs-topbar')).toContainText(repoB);
    await expect(createInput()).toHaveValue('imported: {title}');
    await page.locator('.abs-brand').press('Enter');
    await expect(page.getByText('B 文章')).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(() => [...(state.authSeen.get(repoB) ?? new Set<string>())].some((value) => value.includes(importedPatB)))
      .toBe(true);

    await page.goto('/#/edit?path=src/content/blog/a.md&repo=MOCK-OWNER/repo-a');
    await expect(page.locator('.cm-content')).toContainText('仓库 A 的正文');
    await page.goto('/#/edit?path=content-b/blog/b.md&repo=mock-owner/repo-b');
    await expect(page.locator('.cm-content')).toContainText('仓库 B 的正文');

    // 导入后的明文 PAT 也不能进入浏览器存储。
    const importedStorage = await page.evaluate(() => JSON.stringify(localStorage));
    expect(importedStorage).not.toContain(importedPatA);
    expect(importedStorage).not.toContain(importedPatB);

    await page.locator('.abs-topbar').getByRole('link', { name: '设置', exact: true }).click();
    // Removing the inactive A profile cleans its repository row.
    await rowA.getByRole('button', { name: '移除' }).click();
    await answerConfirm(page, '移除仓库');
    await expect(page.getByText('已移除仓库')).toBeVisible();
    await expect(rowA).toHaveCount(0);
  });
});

test.describe('first-run configuration import (mocked GitHub)', () => {
  test('creates the vault from imported tokens and restores every repository setting', async ({ page }) => {
    const state: RepoMockState = {
      patA: 'pat-imported-a',
      patB: '',
      authSeen: new Map(),
      graphqlCalls: new Map(),
    };
    await page.route('https://api.github.com/**', installGitHubMock(state));
    const imported = {
      format: 'astro-blog-studio/config-export',
      version: 1,
      exportedAt: '2026-01-01T00:00:00.000Z',
      app: { name: 'astro-blog-studio', version: '1.0.0' },
      source: 'live',
      settings: {
        version: 1,
        repo: { owner: 'mock-owner', name: 'repo-a', branch: 'main' },
        repos: [],
        content: {
          rootDir: 'src',
          extensions: ['.md', '.mdx'],
          excludes: [],
          timezone: 'Asia/Shanghai',
          indexConcurrency: 3,
        },
        commit: {
          create: 'imported: {title}',
          update: 'update: {title}',
          delete: 'delete: {title}',
          move: 'move: {title}',
          confirmBeforeCommit: true,
        },
        editor: {
          defaultDir: 'src/content/blog',
          filenameTemplate: '{title}',
          updateUpdatedAt: true,
          layout: 'split',
          showLineNumbers: true,
          fontSize: 15,
          externalImages: false,
          backupUnsaved: true,
        },
        frontmatter: {
          fields: [
            { name: 'title', type: 'string', required: true },
            { name: 'date', type: 'date', required: true },
          ],
        },
        appearance: { theme: 'system', motion: 'full', density: 'cozy' },
        security: { autoLockMinutes: 15 },
        advanced: { debug: false },
      },
      tokens: { [repoA]: state.patA },
    };

    await page.goto('/');
    await expect(page).toHaveURL(/#\/setup/, { timeout: 30_000 });
    await expect(page.getByText('01 樱糖手帐')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '导入配置', exact: true })).toBeVisible();

    await page.getByRole('radio', { name: '密码', exact: true }).check();
    await page.locator('input[placeholder="设置一个密码"]').fill(password);
    await page.locator('input[type="file"]').setInputFiles({
      name: 'config.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(imported)),
    });

    await expect(page.getByText('配置已导入', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('今天写点什么？')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.abs-topbar')).toContainText(repoA);
    await expect(page.getByText('A 文章')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => state.graphqlCalls.get(repoA) ?? 0).toBe(1);
    const auth = state.authSeen.get(repoA) ?? new Set<string>();
    expect(auth.has(`token ${state.patA}`)).toBe(true);
  });
});

test.describe('editing when GitHub is unavailable', () => {
  test.beforeEach(async ({ page }) => {
    await page.route(
      'https://api.github.com/**',
      installGitHubMock({
        patA: 'mock-a',
        patB: '',
        authSeen: new Map(),
        graphqlCalls: new Map(),
      }),
    );
    await page.goto('/');
    await page.locator('input[placeholder="github_pat_…"]').fill('mock-a');
    await page.locator('input[placeholder*="God-2077"]').fill(repoA);
    await page.getByRole('radio', { name: '密码', exact: true }).check();
    await page.locator('input[placeholder="设置一个密码"]').fill(password);
    await page.getByRole('button', { name: /连接仓库/ }).click();
    await expect(page.locator('footer')).toContainText('缓存 1 篇');
  });

  test('restores a missing file in source mode only after confirmation', async ({ page }) => {
    await page.getByText('A 文章', { exact: true }).click();
    const source = page.getByRole('button', { name: '源文件', exact: true });
    await source.click();
    const editor = page.locator('.cm-content');
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText('RECOVER-SOURCE');
    await expect(page.getByText(/本机草稿已保存/)).toBeVisible();
    await page.route('**/contents/**', (route) =>
      route.fulfill({ status: 404, headers: apiHeaders(), json: { message: 'Not Found' } }),
    );
    await page.reload();
    await page.locator('input[type=password]').first().fill(password);
    await page.keyboard.press('Enter');
    const create = page.getByRole('button', { name: /在此路径新建/ });
    await create.click();
    await answerConfirm(page, '取消');
    await expect(editor).toHaveCount(0);
    await create.click();
    await answerConfirm(page, '恢复');
    await expect(source).toHaveAttribute('aria-pressed', 'true');
    await expect(editor).toContainText('RECOVER-SOURCE');
    await expect(editor).toContainText('仓库 A 的正文');
  });

  test('restores the exited tab after a different tab commits and checks its original SHA', async ({ page, context }) => {
    const b = await context.newPage();
    await b.route(
      'https://api.github.com/**',
      installGitHubMock({ patA: 'mock-a', patB: '', authSeen: new Map(), graphqlCalls: new Map() }),
    );
    const writes: string[] = [];
    for (const tab of [page, b]) {
      await tab.route('https://api.github.com/**', async (route) => {
        const req = route.request();
        if (req.method() === 'PUT') {
          writes.push(req.postDataJSON().sha);
          return writes.length === 1
            ? route.fulfill({ headers: apiHeaders(), json: { commit: { sha: 'commit' }, content: { sha: 'next' } } })
            : route.fulfill({ status: 409, headers: apiHeaders(), json: { message: 'Conflict' } });
        }
        if (req.method() === 'GET' && writes.length && req.url().includes('/contents/')) {
          const text = "---\ntitle: 'A 文章'\ndate: '2026-01-01'\n---\nB 的版本\n";
          return route.fulfill({
            headers: apiHeaders(),
            json: {
              type: 'file',
              encoding: 'base64',
              size: Buffer.byteLength(text),
              path: 'src/content/blog/a.md',
              sha: 'next',
              content: Buffer.from(text).toString('base64'),
            },
          });
        }
        return route.fallback();
      });
    }
    await page.getByText('A 文章', { exact: true }).click();
    const url = page.url();
    await b.goto(url);
    const unlock = async (tab: Page) => {
      await tab.locator('input[type="password"]').fill(password);
      await tab.getByRole('button', { name: /揭开封印/ }).click();
    };
    await unlock(b);
    await expect(b.getByRole('textbox', { name: '正文', exact: true })).toBeVisible();
    for (const [tab, text] of [
      [b, 'B 的版本'],
      [page, 'A 私稿 🌸'],
    ] as const) {
      await tab.locator('.cm-content').click();
      await tab.keyboard.press('Control+a');
      await tab.keyboard.insertText(text);
      await expect(tab.getByText(/本机草稿已保存/)).toBeVisible();
    }
    await page.goBack();
    await expect(page.getByText('今天写点什么？')).toBeVisible();
    const submit = async (tab: Page) => {
      await tab.keyboard.press('Control+s');
      await tab.getByRole('button', { name: '确认盖章' }).click();
    };
    await submit(b);
    await expect(b.getByText(/已提交 · 1 个提交/).first()).toBeVisible();
    await page.goto(url);
    await page.reload();
    await unlock(page);
    await expect(page.getByRole('alertdialog')).toContainText('A 私稿 🌸');
    await page.getByRole('button', { name: '恢复草稿' }).click();
    await expect(page.locator('.cm-line')).toHaveText(['A 私稿 🌸']);
    await submit(page);
    await expect(page.getByRole('button', { name: '重新加载远端' })).toBeVisible();
    expect(writes).toEqual(['blob-a', 'blob-a']);
  });

  test('locks editing during a delayed save and advances the base SHA', async ({ page }) => {
    const shas: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('https://api.github.com/**', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      shas.push(route.request().postDataJSON().sha);
      await gate;
      return route.fulfill({ headers: apiHeaders(), json: { commit: { sha: 'commit' }, content: { sha: 'next' } } });
    });
    await page.getByText('A 文章', { exact: true }).click();
    const title = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' }).locator('input.abs-input').first();
    const submit = async (value: string) => {
      await title.fill(value);
      await page.keyboard.press('Control+s');
      await page.getByRole('button', { name: '确认盖章' }).click();
    };
    await submit('First');
    await expect.poll(() => shas.length).toBe(1);
    await expect(page.locator('[inert] .cm-content')).toHaveCount(1);
    await expect(title.locator('xpath=ancestor::*[@inert]')).toHaveCount(1);
    release();
    await expect(page.locator('[inert] .cm-content')).toHaveCount(0);
    await submit('Second');
    await expect.poll(() => shas).toEqual(['blob-a', 'next']);
  });
  test('keeps the cached SHA and local edits through a failed refresh, reload, reconnect and conflict', async ({
    page,
    context,
  }) => {
    // 先在线读取一次，再让 HEAD 失败。60 秒内重开复用文件查询，刷新后只能用加密缓存。
    await page.getByText('A 文章', { exact: true }).click();
    await expect(page.locator('.cm-content')).toContainText('仓库 A 的正文');
    await expect(page.getByText('已打开本机缓存')).toHaveCount(0);
    await page.getByRole('main').getByRole('button', { name: '回到工作台' }).click();
    let unreachable = true;
    let fileReads = 0;
    const writes: Array<{ sha?: string; content: string }> = [];
    await page.route('https://api.github.com/**', async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: apiHeaders() });
      if (request.method() === 'GET' && request.url().includes('/contents/')) fileReads++;
      if (request.method() === 'PUT') {
        writes.push(request.postDataJSON());
        return route.fulfill({ status: 409, headers: apiHeaders(), json: { message: 'Conflict' } });
      }
      if (unreachable) return route.abort('connectionfailed');
      if (request.url().includes('/git/trees/')) {
        return route.fulfill({ headers: apiHeaders(), json: { sha: 'new-tree', tree: [], truncated: false } });
      }
      return route.fallback();
    });
    await page.locator('main').getByRole('button', { name: '检查更新', exact: true }).click();
    await expect(page.locator('main').getByText(/暂时无法连接 GitHub/)).toBeVisible();
    await expect(page.locator('main').getByRole('button', { name: '检查更新', exact: true })).toBeEnabled();
    await page.getByText('A 文章', { exact: true }).click();
    await expect(page.getByText('已打开本机缓存')).toHaveCount(1);
    expect(fileReads).toBe(0);
    const title = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' }).locator('input.abs-input').first();
    await title.fill('断网时修改的标题');
    await expect(page.getByText(/本机草稿已保存/)).toBeVisible();
    await page.reload();
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole('button', { name: /揭开封印/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '恢复草稿' }).click();
    await expect(title).toHaveValue('断网时修改的标题');

    await context.setOffline(true);
    await expect(page.locator('.abs-stamp')).toBeDisabled();
    unreachable = false;
    await context.setOffline(false);
    await expect(page.locator('.abs-stamp')).toBeEnabled();
    await expect(page.locator('.abs-tree-row')).toHaveCount(0);
    await expect(title).toHaveValue('断网时修改的标题');
    expect(writes).toHaveLength(0);
    await page.locator('.abs-stamp').click();
    await page.getByRole('button', { name: '确认盖章' }).click();
    await expect(page.getByRole('dialog').getByText('远端文件已经变化')).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(writes[0]?.sha).toBe('blob-a');
    expect(Buffer.from(writes[0]?.content ?? '', 'base64').toString()).toContain('断网时修改的标题');
    await expect(title).toHaveValue('断网时修改的标题');
  });

  test('allows local creation, but never opens a blank file or masks permission and missing-file responses', async ({
    page,
  }) => {
    let status = 503;
    await page.route('**/contents/**', (route) => route.fulfill({ status, headers: apiHeaders(), json: {} }));
    await page.goto('/#/edit?path=src/uncached.md');
    await expect(page.locator('main [role=alert]')).toContainText('GitHub 返回了服务器错误');
    await expect(page.locator('.cm-editor')).toHaveCount(0);
    await expect(page.getByText(/在此路径新建/)).toHaveCount(0);
    status = 403;
    await page.goto('/#/edit?path=src/content/blog/a.md');
    await expect(page.locator('main [role=alert]')).toContainText('令牌没有这个仓库');
    await expect(page.locator('.cm-editor')).toHaveCount(0);
    status = 404;
    await page.locator('main').getByRole('button', { name: '重试' }).click();
    await expect(page.getByText(/在此路径新建/)).toBeVisible();
    status = 503;
    await page.locator('main').getByRole('button', { name: '重试' }).click();
    await expect(page.getByText('已打开本机缓存')).toBeVisible();
    await expect(page.locator('.cm-content')).toContainText('仓库 A 的正文');
    await page.getByRole('main').getByRole('button', { name: '回到工作台' }).click();
    await page.route('https://api.github.com/**', (route) => route.abort());
    await page.locator('main').getByRole('button', { name: '检查更新', exact: true }).click();
    await expect(page.locator('main').getByText(/暂时无法连接 GitHub/)).toBeVisible();
    await page.locator('main').getByRole('button', { name: '新建文章' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('标题', { exact: true }).fill('本机新稿');
    await dialog.getByRole('button', { name: '开始起草' }).click();
    await expect(page.getByText(/本机草稿已保存/)).toBeVisible();
    await expect(page.getByRole('button', { name: '保存草稿', exact: true })).toBeVisible();
    const creates: Array<{ sha?: string }> = [];
    await page.route('**/contents/**', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      creates.push(route.request().postDataJSON());
      return route.fulfill({
        status: 201,
        headers: apiHeaders(),
        json: { commit: { sha: 'created' }, content: { sha: 'new' } },
      });
    });
    await page.locator('.abs-stamp').click();
    await page.getByRole('button', { name: '确认创建' }).click();
    await expect(page.getByText('已创建并提交 · 1 个提交')).toBeVisible();
    expect(creates).toHaveLength(1);
    expect(creates[0]).not.toHaveProperty('sha');
  });
});

test.describe('unlock return (mocked GitHub)', () => {
  test('returns to the page that was locked after unlocking', async ({ page }) => {
    const state: RepoMockState = {
      patA: 'pat-return',
      patB: '',
      authSeen: new Map(),
      graphqlCalls: new Map(),
    };
    await page.route('https://api.github.com/**', installGitHubMock(state));

    await page.goto('/');
    await expect(page).toHaveURL(/#\/setup/, { timeout: 30_000 });
    await page.locator('input[placeholder="github_pat_…"]').fill(state.patA);
    await page.locator('input[placeholder*="God-2077"]').fill(repoA);
    await page.getByRole('radio', { name: '密码', exact: true }).check();
    await page.locator('input[placeholder="设置一个密码"]').fill(password);
    await page.getByRole('button', { name: /连接仓库/ }).click();
    await expect(page.getByText('今天写点什么？')).toBeVisible({ timeout: 30_000 });

    // 深链刷新会丢失内存会话；受保护路由要把当前地址记进解锁页。
    await page.goto('/#/edit?path=src/content/blog/a.md');
    await expect(page.locator('.cm-editor')).toBeVisible({ timeout: 30_000 });
    await page.reload();
    await expect(page).toHaveURL(/#\/unlock/, { timeout: 15_000 });
    // 解锁页自身刷新后，来源仍应在 history state 里。
    await page.reload();
    await expect(page).toHaveURL(/#\/unlock/, { timeout: 15_000 });
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole('button', { name: /揭开封印/ }).click();
    await expect(page).toHaveURL(/#\/edit\?path=src\/content\/blog\/a\.md/, { timeout: 15_000 });
    await expect(page.locator('.cm-editor')).toBeVisible({ timeout: 30_000 });

    await page.locator('.cm-content').click();
    await page.keyboard.type('local edit');
    await expect(page.getByText(/本地草稿 .*远程修改 2025-03-05/)).toBeVisible();
    await page.reload();
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole('button', { name: /揭开封印/ }).click();
    await expect(page.getByRole('alertdialog').getByText(/本地草稿 .*远程修改 2025-03-05/)).toBeVisible();
    await page.getByRole('alertdialog').getByRole('button', { name: /丢弃/ }).click();

    // 顶栏「锁定」后应回到编辑器。
    await page.locator('.abs-topbar').getByRole('button', { name: '锁定', exact: true }).click();
    await expect(page).toHaveURL(/#\/unlock/, { timeout: 15_000 });
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole('button', { name: /揭开封印/ }).click();
    await expect(page).toHaveURL(/#\/edit\?path=src\/content\/blog\/a\.md/, { timeout: 15_000 });
    await expect(page.locator('.cm-editor')).toBeVisible({ timeout: 30_000 });

    // 设置页「立即锁定」后应回到设置页。
    await page.locator('.abs-topbar').getByRole('link', { name: '设置', exact: true }).click();
    await expect(page).toHaveURL(/#\/settings/, { timeout: 15_000 });
    await page.getByRole('button', { name: '立即锁定', exact: true }).click();
    await expect(page).toHaveURL(/#\/unlock/, { timeout: 15_000 });
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole('button', { name: /揭开封印/ }).click();
    await expect(page).toHaveURL(/#\/settings/, { timeout: 15_000 });
  });
});

test.describe('plain text files (mocked GitHub)', () => {
  test('opens configured non-Markdown files without frontmatter, preview, or mode switch', async ({ page }) => {
    const state: RepoMockState = {
      patA: 'pat-plain',
      patB: '',
      authSeen: new Map(),
      graphqlCalls: new Map(),
    };
    await page.route('https://api.github.com/**', installGitHubMock(state));

    await page.goto('/');
    await expect(page).toHaveURL(/#\/setup/, { timeout: 30_000 });
    await page.locator('input[placeholder="github_pat_…"]').fill(state.patA);
    await page.locator('input[placeholder*="God-2077"]').fill(repoA);
    await page.getByRole('radio', { name: '密码', exact: true }).check();
    await page.locator('input[placeholder="设置一个密码"]').fill(password);
    await page.getByRole('button', { name: /连接仓库/ }).click();
    await expect(page.getByText('今天写点什么？')).toBeVisible({ timeout: 30_000 });

    await page.locator('.abs-topbar').getByRole('link', { name: '设置', exact: true }).click();
    const extensions = page.locator('label.abs-field').filter({ hasText: '文件扩展名' }).locator('input');
    await extensions.fill('.md, .mdx, .txt');
    await page.getByRole('button', { name: '保存设置' }).click();
    await expect(page.getByText('设置已保存').last()).toBeVisible();

    // 顶栏按钮横跨到页面中央，点击左侧印章避开刚弹出的「设置已保存」提示。
    await page.locator('.abs-brand .abs-seal').click();
    const tree = page.locator('aside');
    const plain = tree.getByRole('button', { name: 'plain.txt', exact: true });
    await expect(plain).toBeVisible({ timeout: 30_000 });
    await plain.click();

    await expect(page).toHaveURL(/plain\.txt/);
    await expect(page.locator('.cm-editor')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('plain · 纯文本')).toBeVisible();
    await expect(page.locator('.cm-content')).toContainText("title: 'not frontmatter'");
    await expect(page.locator('.cm-content')).toContainText('plain body');

    // No frontmatter paper, preview column, or form/source switch.
    await expect(page.getByText('frontmatter', { exact: true })).toHaveCount(0);
    await expect(page.locator('.abs-preview')).toHaveCount(0);
    await expect(page.getByText('预览 · 实时')).toHaveCount(0);
    await expect(page.locator('.abs-seg')).toHaveCount(0);
    await expect(page.locator('.abs-field').filter({ hasText: 'title' })).toHaveCount(0);
  });
});

test.describe('content root at the repository root (mocked GitHub)', () => {
  test('keeps a root-level article in the index card when the content root is /', async ({ page }) => {
    const state: RepoMockState = {
      patA: 'pat-root',
      patB: '',
      authSeen: new Map(),
      graphqlCalls: new Map(),
    };
    await page.route('https://api.github.com/**', installGitHubMock(state));

    await page.goto('/');
    await expect(page).toHaveURL(/#\/setup/, { timeout: 30_000 });

    await page.locator('input[placeholder="github_pat_…"]').fill(state.patA);
    await page.locator('input[placeholder*="God-2077"]').fill(repoRoot);
    await page.locator('label.abs-field').filter({ hasText: '文章根目录' }).locator('input').fill('/');
    await page.getByRole('radio', { name: '密码', exact: true }).check();
    await page.locator('input[placeholder="设置一个密码"]').fill(password);
    await page.getByRole('button', { name: /连接仓库/ }).click();
    await expect(page.getByText('今天写点什么？')).toBeVisible({ timeout: 30_000 });

    // The index card lists the root-level post next to its folders.
    const tree = page.locator('aside');
    // The cache card in the same aside also reports "4 篇"; scope the count to the index card header.
    const indexCard = tree.locator('.abs-paper').filter({ hasText: '索引卡' });
    await expect(indexCard.getByText('4 篇')).toBeVisible({ timeout: 30_000 });
    await expect(tree.getByRole('button', { name: 'abc.md', exact: true })).toBeVisible();
    await expect(tree.getByRole('button', { name: /^notes/ })).toBeVisible();
    await expect(tree.getByRole('button', { name: /^src/ })).toBeVisible();
    await expect(page.locator('main').getByText('根目录笔记')).toBeVisible({ timeout: 30_000 });

    // 空文件必须出现在工作台摘要中，重新检查不再读取正文。
    const empty = page.locator('main').getByText('empty', { exact: true });
    await expect(empty).toBeVisible();
    expect(state.graphqlCalls.get(repoRoot)).toBe(1);
    await page.locator('main').getByRole('button', { name: '检查更新', exact: true }).click();
    await expect(page.getByText('已是最新', { exact: true }).first()).toBeVisible();
    expect(state.graphqlCalls.get(repoRoot)).toBe(1);
    await empty.click();
    await expect(page).toHaveURL(/#\/edit\?path=empty\.md/);
    await expect(page.locator('.cm-content')).toBeVisible();
    await expect(page.locator('.cm-content')).toHaveText('');

    // The post opens in the editor with its own content.
    await tree.getByRole('button', { name: 'abc.md', exact: true }).click();
    await expect(page).toHaveURL(/#\/edit\?path=abc\.md/, { timeout: 30_000 });
    await expect(page.locator('.abs-field').filter({ hasText: 'title' }).locator('input')).toHaveValue('根目录笔记');
    await expect(page.locator('.abs-preview')).toContainText('根目录正文');
  });
});

test('plaintext mode opens directly, preserves the vault across mode changes and handles corruption', async ({ page }) => {
  const state: RepoMockState = { patA: 'mock-plain', patB: '', authSeen: new Map(), graphqlCalls: new Map() };
  await page.route('https://api.github.com/**', installGitHubMock(state));
  await page.goto('/');
  await expect(page.getByRole('radio', { name: '设备指纹', exact: true })).toBeChecked();
  await page.locator('input[placeholder="github_pat_…"]').fill(state.patA);
  await page.locator('input[placeholder*="God-2077"]').fill(repoA);
  const plain = page.getByRole('radio', { name: '明文免密' });
  await plain.check();
  await expect(page.getByRole('note').filter({ hasText: '数据密钥以明文' })).toBeVisible();
  await expect(page.getByPlaceholder('设置一个密码')).toHaveCount(0);
  await page.getByRole('button', { name: /连接仓库/ }).click();
  await expect(page.getByText('今天写点什么？')).toBeVisible();
  const lock = page.getByRole('button', { name: '锁定', exact: true });
  await expect(lock).toHaveCount(0);
  const navigations: string[] = [];
  page.on('framenavigated', (frame) => navigations.push(frame.url()));
  await page.reload();
  await expect(page.getByText('今天写点什么？')).toBeVisible();
  expect(navigations.some((url) => url.includes('#/unlock'))).toBe(false);
  await page.locator('.abs-topbar').getByRole('link', { name: '设置', exact: true }).click();
  await expect(plain).toBeChecked();
  await expect(page.getByText(/自动锁定（分钟/)).toHaveCount(0);
  await expect(page.getByText('立即锁定')).toHaveCount(0);
  await page.getByRole('button', { name: '导出配置', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('文件包含明文 PAT')).toBeVisible();
  const downloading = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '继续导出' }).click();
  const exported = await readDownloadedJson<{ tokens: Record<string, string> }>(await downloading);
  expect(exported.tokens[repoA] === state.patA).toBe(true);
  expect(
    await page.evaluate((json) => {
      const raw = localStorage.getItem('abs.vault.v1') ?? '';
      const key = JSON.parse(raw).plainDataKey;
      return Boolean(key) && !json.includes(key);
    }, JSON.stringify(exported)),
  ).toBe(true);
  await page.getByRole('radio', { name: '密码', exact: true }).check();
  await page.getByPlaceholder('输入新密码').fill(password);
  const update = page.getByRole('button', { name: '更新解锁方式' });
  await update.click();
  await expect(lock).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/#\/unlock/);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole('button', { name: '揭开封印' }).click();
  await plain.check();
  await update.click();
  await expect(lock).toHaveCount(0);
  await page.reload();
  await expect(plain).toBeChecked();
  await page.evaluate(() => {
    const payload = JSON.parse(localStorage.getItem('abs.vault.v1') ?? '');
    localStorage.setItem('abs.vault.v1', JSON.stringify({ ...payload, plainDataKey: 'invalid' }));
  });
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('无法用本机密钥');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('abs.vault.v1') ?? '').plainDataKey === 'invalid')).toBe(
    true,
  );
});

test('plaintext warning fits the mobile setup page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('radio', { name: '明文免密' }).check();
  const warning = page.getByRole('note').filter({ hasText: '数据密钥以明文' });
  await expect(warning).toBeVisible();
  expect(
    await warning.evaluate((el) => el.getBoundingClientRect().right <= window.innerWidth && el.scrollWidth <= el.clientWidth),
  ).toBe(true);
});
