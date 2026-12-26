import { expect, type Page, test } from '@playwright/test';

const article = '/?demo=1#/edit?path=src/content/blog/note/便笺-Markdown-备忘单.md';

async function replaceText(page: Page, text: string) {
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(text);
}

test('preview tasks follow the editor history and the full-screen save returns to the stamp', async ({ page }) => {
  await page.goto(article);
  const task = page.getByRole('checkbox', { name: 'Update the website' });
  const preview = page.locator('.abs-preview');
  await replaceText(page, '- [x] Write the press release\n- [ ] Update the website\n- [ ] Contact the media');
  await expect(preview.getByRole('checkbox')).toHaveCount(3);
  await expect(preview.getByRole('checkbox').first()).toBeChecked();
  await task.check();
  await expect(page.locator('.cm-content')).toContainText('[x] Update the website');
  await page.keyboard.press('Control+z');
  await expect(task).not.toBeChecked();
  await expect(page.locator('.cm-content')).toContainText('[ ] Update the website');
  await page.getByRole('button', { name: '全屏预览' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await task.check();
  await page.keyboard.press('Control+s');
  const submit = page.getByRole('button', { name: '确认盖章' });
  await expect(submit).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(submit).toBeHidden();
  await expect(task).toBeChecked();
  await page.keyboard.press('Control+s');
  await expect(submit).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('已提交 · 1 个提交')).toBeVisible();
  await expect(task).toBeChecked();
  await task.uncheck();
  await expect(page.locator('.cm-content')).toContainText('[ ] Update the website');
});

test('preview tabs persist, preserve the source buffer and work on a phone', async ({ page }) => {
  await page.goto('/?demo=1#/settings');
  await expect(page.getByRole('button', { name: '侧边或底部' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '分段切换' }).click();
  await page.getByRole('button', { name: '保存设置' }).click();
  await expect(page.getByText('设置已保存')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(article);
  await page.reload();
  const tab = page.getByRole('button', { name: '预览', exact: true });
  const source = page.getByRole('button', { name: '源文件', exact: true });
  await source.click();
  await replaceText(page, '---\ntitle: keep # untouched\n---\n- [ ] 同名\n  - [ ] 同名\n- [ ] 同名\n\n```css\n- [ ] 同名\n```');
  await tab.click();
  await expect(page.locator('.cm-content')).toBeHidden();
  const tasks = page.getByRole('checkbox', { name: '同名' });
  await expect(tasks).toHaveCount(3);
  await tasks.nth(1).check();
  await page.getByRole('button', { name: '全屏预览' }).click();
  await expect(page.getByRole('button', { name: '退出全屏' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tab).toHaveAttribute('aria-pressed', 'true');
  await expect(tasks.nth(1)).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await source.click();
  await expect(page.locator('.cm-content')).toContainText('title: keep # untouched');
  await expect(page.locator('.cm-line').nth(4)).toHaveText('  - [x] 同名');
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+z');
  await expect(page.locator('.cm-line').nth(4)).toHaveText('  - [ ] 同名');
});

test('renders diagrams and formulas with isolated fallback for broken or external diagrams', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('example.invalid')) requests.push(req.url());
  });
  await page.goto(article);
  await replaceText(
    page,
    [
      '公式 $x^2$ 和 \\(y^2\\)',
      '$$\\frac{x^2}{y}$$',
      '\\[x^2\\]',
      '```mermaid',
      'flowchart LR',
      'A[开始] --> B[完成]',
      '```',
      '```mermaid',
      'bad diagram',
      '```',
      '```mermaid',
      'graph LR',
      'A@{ img: "https://example.invalid/x.png" }',
      '```',
    ].join('\n'),
  );
  await expect(page.locator('.katex')).toHaveCount(4);
  await expect(page.locator('.katex-display')).toHaveCount(2);
  const diagram = page.getByRole('img', { name: 'Mermaid 图表' });
  await expect(diagram).toBeVisible({ timeout: 30000 });
  await expect.poll(() => diagram.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByText(/图表无法显示/)).toHaveCount(2);
  expect(requests).toEqual([]);
  await replaceText(page, '```mermaid\nsequenceDiagram\nAlice->>Bob: Hello\n```');
  await expect(page.locator('.katex')).toHaveCount(0);
  await expect(diagram).toBeVisible();
  await expect(page.getByText(/图表无法显示/)).toHaveCount(0);
});
