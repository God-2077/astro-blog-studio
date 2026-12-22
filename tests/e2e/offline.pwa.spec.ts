import { expect, test } from '@playwright/test';

test('unlocks offline, edits a cached post and starts a new daybook post from the precached app', async ({ page, context }) => {
  const path = 'post/笔记.md';
  const text = "---\r\ntitle: '断网前的文章'\r\ndate: '2026-01-01'\r\n---\r\n缓存正文\r\n";
  const writes: string[] = [];
  await context.route('https://api.github.com/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204 });
    if (url.pathname === '/graphql') {
      return route.fulfill({ json: { data: { repository: { f0: { oid: 'original', byteSize: text.length, text } } } } });
    }
    if (request.method() !== 'GET') writes.push(request.method());
    if (url.pathname.includes('/git/trees/')) {
      return route.fulfill({ json: { sha: 'head', tree: [{ path, type: 'blob', sha: 'original' }], truncated: false } });
    }
    return route.fulfill({ json: { default_branch: 'main', private: true, permissions: { push: true } } });
  });
  await page.goto('/');
  await page.locator('input[placeholder="github_pat_…"]').fill('offline-fixture');
  await page.locator('input[placeholder*="God-2077"]').fill('mock-owner/daybook');
  await page.getByRole('checkbox', { name: /作为 daybook 内容仓库/ }).check();
  await page.getByRole('radio', { name: '密码', exact: true }).check();
  await page.locator('input[placeholder="设置一个密码"]').fill('offline-fixture-password');
  await page.getByRole('button', { name: /连接仓库/ }).click();
  await expect(page.locator('footer')).toContainText('缓存 1 篇');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });

  // 关闭网络后第一次加载编辑器代码，同时从加密的 IndexedDB 重建索引。
  await context.setOffline(true);
  await page.reload();
  await page.locator('input[type="password"]').fill('offline-fixture-password');
  await page.getByRole('button', { name: /揭开封印/ }).click();
  await expect(page.getByText(/暂时无法连接 GitHub/)).toBeVisible();
  await expect(page.getByText('断网前的文章')).toBeVisible();
  await page.locator('#tree-search').fill('笔记');
  await page.locator('.abs-tree-row').filter({ hasText: '笔记.md' }).click();
  await expect(page.getByText('已打开本机缓存')).toBeVisible();
  await page
    .locator('[data-sonner-toast]')
    .filter({ hasText: '已打开本机缓存' })
    .getByRole('button', { name: '关闭提示' })
    .click();
  await expect(page.locator('.cm-content')).toContainText('缓存正文');
  await expect(page.locator('.abs-stamp')).toBeDisabled();
  await page.getByRole('button', { name: '源文件', exact: true }).click();
  await expect(page.getByText('CRLF 保留')).toBeVisible();
  await page.locator('.cm-content').press('Control+End');
  await page.keyboard.insertText('断网后追加');
  const save = page.getByRole('button', { name: '保存草稿', exact: true });
  await save.click();
  await expect(page.getByText('已存入本机草稿箱')).toBeVisible();
  const back = page.getByRole('main').getByRole('button', { name: '回到工作台' });
  await back.click();
  await page.locator('main').getByRole('button', { name: '新建', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /^文章/ }).click();
  await dialog.getByLabel('标题', { exact: true }).fill('离线新稿');
  await dialog.getByLabel('文件名').fill('笔记');
  await dialog.getByRole('button', { name: '开始起草' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByLabel('文件名').fill('offline');
  await dialog.getByRole('button', { name: '开始起草' }).click();
  await expect(page.locator('.abs-stamp')).toBeDisabled();
  await expect(page.getByText(/本机草稿已保存/)).toBeVisible();
  await save.click();
  await expect(page.getByText(/草稿箱 \d{2}:\d{2}/)).toBeVisible();
  await back.click();
  await page
    .getByRole('button', { name: /草稿箱/ })
    .first()
    .click();
  await expect(page.getByText('离线新稿', { exact: true })).toBeVisible();
  await page.getByText('断网前的文章', { exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('断网后追加');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(writes).toEqual([]);
});
