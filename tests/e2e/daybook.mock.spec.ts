import { expect, type Page, type Route, test } from '@playwright/test';

const password = process.env.E2E_PASSWORD ?? 'studio-e2e-password';
const daybookRepo = 'mock-owner/daybook';

type MockFile = { path: string; sha: string; text: string };

const files: Record<string, MockFile[]> = {};

interface MockState {
  pat: string;
  authSeen: Set<string>;
  graphqlCalls: number;
}

function apiHeaders(): Record<string, string> {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'access-control-allow-headers': 'authorization, x-github-api-version, content-type, accept',
    'access-control-expose-headers': 'x-ratelimit-limit, x-ratelimit-remaining, x-ratelimit-reset',
    'content-type': 'application/json',
  };
}

function installGitHubMock(state: MockState) {
  return async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: apiHeaders() });
      return;
    }
    const url = new URL(request.url());
    state.authSeen.add(request.headers().authorization ?? '');

    if (url.pathname === '/graphql') {
      state.graphqlCalls += 1;
      let variables: Record<string, string> = {};
      try {
        const body = request.postDataJSON() as { variables?: Record<string, string> };
        variables = body.variables ?? {};
      } catch {
        // A malformed body simply yields no files.
      }
      const repository: Record<string, { oid: string; byteSize: number; text: string } | null> = {};
      for (const [key, expression] of Object.entries(variables)) {
        const alias = /^e(\d+)$/.exec(key);
        if (!alias) continue;
        const path = expression.slice(expression.indexOf(':') + 1);
        const file = (files[daybookRepo] ?? []).find((entry) => entry.path === path);
        repository[`f${alias[1]}`] = file ? { oid: file.sha, byteSize: Buffer.byteLength(file.text), text: file.text } : null;
      }
      await route.fulfill({ status: 200, headers: apiHeaders(), body: JSON.stringify({ data: { repository } }) });
      return;
    }

    const match = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url.pathname);
    if (!match) {
      await route.fulfill({ status: 404, headers: apiHeaders(), body: JSON.stringify({ message: 'Not Found' }) });
      return;
    }
    const [, owner = '', name = '', rest = ''] = match;
    const slug = `${owner}/${name}`;
    if (slug !== daybookRepo) {
      await route.fulfill({ status: 404, headers: apiHeaders(), body: JSON.stringify({ message: 'Not Found' }) });
      return;
    }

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
      await route.fulfill({
        status: 200,
        headers: apiHeaders(),
        body: JSON.stringify({
          sha: 'tree-daybook',
          tree: (files[slug] ?? []).map((file) => ({
            path: file.path,
            type: 'blob',
            sha: file.sha,
            size: Buffer.byteLength(file.text),
          })),
          truncated: false,
        }),
      });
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

function shanghaiToday(): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const value = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

test.describe('daybook content repository (mocked GitHub)', () => {
  test('indexes only daybook directories/config files and creates a numbered diary', async ({ page }: { page: Page }) => {
    const today = shanghaiToday();
    const state: MockState = { pat: 'pat-daybook', authSeen: new Set(), graphqlCalls: 0 };
    files[daybookRepo] = [
      {
        path: `daily/${today}-01.md`,
        sha: 'blob-daily',
        text: `---\ndate: '${today}'\ntitle: '今天的日记'\n---\n今天已经写了一篇。\n`,
      },
      {
        path: 'post/hello-content-repo.mdx',
        sha: 'blob-post',
        text: "---\ndate: '2026-01-02'\ntitle: '内容仓库文章'\ncategories: []\ntags: []\ncap: true\n---\n文章正文\n",
      },
      {
        path: 'pages/guestbook.md',
        sha: 'blob-page',
        text: "---\ntitle: '留言板'\ndate: '2026-01-03'\n---\n留言板正文\n",
      },
      { path: 'config/site.ts', sha: 'blob-site', text: "export const site = { title: 'Daybook' };\n" },
      { path: 'config/links.ts', sha: 'blob-links', text: 'export const links = [];\n' },
      { path: 'spec/about.mdx', sha: 'blob-about', text: '这是关于页正文。\n' },
      { path: 'README.md', sha: 'blob-readme', text: '# Daybook\n' },
      { path: 'schema.ts', sha: 'blob-schema', text: 'export const dailySchema = {};\n' },
    ];
    await page.route('https://api.github.com/**', installGitHubMock(state));

    await page.goto('/');
    await expect(page).toHaveURL(/#\/setup/, { timeout: 30_000 });
    await page.locator('input[placeholder="github_pat_…"]').fill(state.pat);
    await page.locator('input[placeholder*="God-2077"]').fill(daybookRepo);
    await page.getByRole('checkbox', { name: /作为 daybook 内容仓库/ }).check();
    const setupRoot = page.locator('label.abs-field').filter({ hasText: '根目录' }).locator('input');
    await expect(setupRoot).toBeDisabled();
    await expect(setupRoot).toHaveValue('');
    await page.getByRole('radio', { name: '密码', exact: true }).check();
    await page.locator('input[placeholder="设置一个密码"]').fill(password);
    await page.getByRole('button', { name: /连接仓库/ }).click();
    await expect(page.getByText('今天写点什么？')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('今天的日记')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => state.graphqlCalls).toBe(1);

    // Exactly the daybook directories and auxiliary files enter the index card.
    for (const path of [
      `daily/${today}-01.md`,
      'post/hello-content-repo.mdx',
      'pages/guestbook.md',
      'config/site.ts',
      'config/links.ts',
      'spec/about.mdx',
    ]) {
      await expect(page.locator(`.abs-tree-row[title="${path}"]`).first()).toBeVisible();
    }
    await expect(page.locator('.abs-tree-row[title="README.md"]')).toHaveCount(0);
    await expect(page.locator('.abs-tree-row[title="schema.ts"]')).toHaveCount(0);
    await expect(page.locator('.abs-tree-row[title="public/avatar.svg"]')).toHaveCount(0);

    // 已有 MDX 文章读取整篇验证开关，单独页面不提供该字段。
    const cap = page.getByRole('checkbox', { name: 'cap', exact: true });
    await page.locator('.abs-tree-row[title="post/hello-content-repo.mdx"]').first().click();
    await expect(cap).toBeChecked();
    await expect(cap).toHaveAccessibleDescription('Cap 人机验证');
    await page.locator('.abs-tree-row[title="pages/guestbook.md"]').first().click();
    await expect(page.locator('.cm-content')).toContainText('留言板正文');
    await expect(cap).toHaveCount(0);

    // The fixed daybook field editor is hidden in settings; the root directory is the repo root.
    await page.locator('.abs-topbar').getByRole('link', { name: '设置', exact: true }).click();
    const contentSection = page.locator('section.abs-paper').filter({ hasText: '内容与排除' });
    const settingsRoot = contentSection.locator('label.abs-field').filter({ hasText: '根目录' }).locator('input');
    await expect(settingsRoot).toBeDisabled();
    await expect(settingsRoot).toHaveValue('');
    await expect(page.getByRole('button', { name: /Frontmatter 字段/ })).toHaveCount(0);
    await page.locator('.abs-brand').click();
    await expect(page.getByText('今天写点什么？')).toBeVisible({ timeout: 30_000 });

    // Dashboard 新建 opens the type chooser instead of the generic post dialog.
    const newButton = page.locator('.abs-btn-primary:visible').filter({ hasText: '新建' }).first();
    await expect(newButton).toBeVisible();
    await newButton.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: '新建什么？' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /^日记/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /^文章/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /^单独页面/ })).toBeVisible();

    const subdir = dialog.getByLabel('子目录');
    const filename = dialog.getByLabel('文件名');
    // Article and standalone page use the same second dialog with fixed dirs.
    await dialog.getByRole('button', { name: /^文章/ }).click();
    await expect(dialog.getByRole('heading', { name: '新建文章' })).toBeVisible();
    await expect(dialog.locator('.abs-daybook-dir > span')).toHaveText('post');
    await expect(dialog.getByLabel('标题', { exact: true })).toBeVisible();
    await expect(filename).toHaveValue('');
    await page.setViewportSize({ width: 640, height: 829 });
    await expect(subdir).toHaveCSS('text-align', 'left');
    const directoryBox = await dialog.locator('.abs-daybook-dir').boundingBox();
    const filenameBox = await filename.boundingBox();
    expect(directoryBox?.y).toBe(filenameBox?.y);
    expect(directoryBox?.width).toBe(filenameBox?.width);
    await page.setViewportSize({ width: 390, height: 844 });
    const narrowDirectory = await dialog.locator('.abs-daybook-dir').boundingBox();
    const narrowFilename = await filename.boundingBox();
    expect(narrowDirectory?.x).toBe(narrowFilename?.x);
    expect(narrowDirectory?.width).toBe(narrowFilename?.width);
    expect(narrowFilename?.y).toBeGreaterThan(narrowDirectory?.y ?? Infinity);
    await expect(subdir).toHaveAttribute('placeholder', '子目录');
    await subdir.fill('my-dir');
    await filename.fill('my-post');
    await expect(dialog.getByText('post/my-dir/my-post.md', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: '返回类型选择' }).first().click();
    await expect(dialog.getByRole('heading', { name: '新建什么？' })).toBeVisible();

    await dialog.getByRole('button', { name: /^单独页面/ }).click();
    await expect(dialog.getByRole('heading', { name: '新建单独页面' })).toBeVisible();
    await expect(dialog.locator('.abs-daybook-dir > span')).toHaveText('pages');
    await expect(subdir).toHaveValue('');
    await subdir.fill('nested/info');
    await filename.fill('about');
    await expect(dialog.getByText('pages/nested/info/about.md', { exact: true })).toBeVisible();
    await expect(dialog.getByLabel('标题', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: '返回类型选择' }).first().click();

    await dialog.getByRole('button', { name: /^日记/ }).click();
    await expect(dialog.getByRole('heading', { name: '新建日记' })).toBeVisible();
    const year = today.slice(0, 4);
    const md = today.slice(5);
    await expect(subdir).toHaveValue(year);
    await expect(filename).toHaveValue(`${md}-01`);
    await subdir.fill('../post');
    await expect(dialog.getByRole('button', { name: /开始起草/ })).toBeDisabled();
    await subdir.fill(year);

    await expect(dialog.getByLabel('标题（可选）', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: /开始起草/ }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => decodeURIComponent(page.url())).toContain(`path=daily/${year}/${md}-01.md`);

    // A daily draft starts with daily-only fields; post-only arrays are not shown.
    const fieldLabels = page.locator('.abs-field > span');
    await expect(page.getByRole('checkbox', { name: 'hideHomeTitle', exact: true })).toBeVisible();
    await expect(cap).not.toBeChecked();
    await cap.check();
    await page.getByRole('button', { name: '源文件', exact: true }).click();
    await expect(page.locator('.cm-content')).toContainText('cap: true');
    await page.getByRole('button', { name: '表单', exact: true }).click();
    await expect(cap).toBeChecked();
    await expect(fieldLabels.filter({ hasText: /^category$/ })).toBeVisible();
    await expect(fieldLabels.filter({ hasText: /^categories$/ })).toHaveCount(0);
    await expect(fieldLabels.filter({ hasText: /^keywords$/ })).toHaveCount(0);

    // hideFrom is a multi-select over the seven Daybook surfaces, not a free list.
    const hideFromGroup = page.getByRole('group', { name: 'hideFrom' });
    await expect(hideFromGroup.getByRole('checkbox')).toHaveCount(7);
    for (const option of ['home', 'rss', 'archive', 'search', 'tag', 'category', 'sitemap']) {
      await expect(hideFromGroup.getByRole('checkbox', { name: option })).toBeVisible();
    }
    await expect(page.getByText('home / home_rss / rss / all')).toHaveCount(0);
    await page
      .locator('section.abs-paper')
      .filter({ hasText: 'FRONTMATTER' })
      .locator('input.abs-input')
      .first()
      .fill('新日记');
    await expect(page.getByText(/本机草稿已保存/).first()).toBeVisible({ timeout: 10000 });
    await page.locator('.abs-brand').click();
    await page.getByRole('button', { name: '离开', exact: true }).click();
    await newButton.click();
    await dialog.getByRole('button', { name: /^日记/ }).click();
    await expect(filename).toHaveValue(`${md}-02`);
    await subdir.fill(`${year}/travel`);
    await expect(filename).toHaveValue(`${md}-01`);
    await filename.fill('travel');
    await subdir.fill(year);
    await expect(filename).toHaveValue('travel');
  });
});
