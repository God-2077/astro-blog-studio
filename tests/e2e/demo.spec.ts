import { expect, type Page, test } from '@playwright/test';
import { readDownloadedJson } from './download';

/** 等 sonner 确认条出现，再点其中一个按钮（取代原生 confirm 的 accept）。 */
async function answerConfirm(page: Page, label: string): Promise<void> {
  const confirm = page.locator('[data-abs-confirm]').last();
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: label }).click();
  await expect(confirm).toBeHidden();
}

/** 从浏览器实际渲染的文字与纸面色计算对比度。 */
async function tokenContrast(
  page: Page,
  toast?: 'success' | 'error' | 'confirm',
): Promise<Array<{ color: string; ratio: number }>> {
  return page.evaluate((toast) => {
    const parse = (value: string): [number, number, number] => {
      const text = value.trim();
      if (text.startsWith('#')) {
        const hex = text.slice(1);
        const full =
          hex.length === 3
            ? hex
                .split('')
                .map((part) => part + part)
                .join('')
            : hex;
        return [
          Number.parseInt(full.slice(0, 2), 16) / 255,
          Number.parseInt(full.slice(2, 4), 16) / 255,
          Number.parseInt(full.slice(4, 6), 16) / 255,
        ];
      }
      const body = /^rgba?\(([^)]+)\)$/.exec(text)?.[1];
      if (!body) throw new Error(`unsupported color: ${value}`);
      const [red = 0, green = 0, blue = 0] = body.split(',').map((part) => Number.parseFloat(part));
      return [red / 255, green / 255, blue / 255];
    };
    const channel = (value: number): number => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    const luminance = ([red = 0, green = 0, blue = 0]: [number, number, number]): number =>
      0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
    const contrast = (first: [number, number, number], second: [number, number, number]): number => {
      const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
      return ((lighter ?? 0) + 0.05) / ((darker ?? 0) + 0.05);
    };

    const selector =
      toast === 'confirm' ? '[data-sonner-toast]:has([data-abs-confirm])' : `[data-sonner-toast][data-type="${toast}"]`;
    const root = document.querySelector(toast ? selector : '.cm-content');
    if (!root) throw new Error('contrast target missing');
    const paper = toast
      ? getComputedStyle(root).backgroundColor
      : getComputedStyle(document.documentElement).getPropertyValue('--abs-paper');
    const elements =
      toast === 'confirm'
        ? 'legend, p, button'
        : toast
          ? '[data-title], [data-description], [data-close-button]'
          : 'span[class]';
    const colors = new Map<string, number>();
    for (const span of root.querySelectorAll(elements)) {
      const color = getComputedStyle(span).color;
      colors.set(color, contrast(parse(color), parse(paper)));
    }
    return [...colors].map(([color, ratio]) => ({ color, ratio }));
  }, toast);
}

test.describe('demo mode', () => {
  test('switches between isolated Daybook and Astro demos without GitHub', async ({ page }) => {
    const calls: string[] = [];
    await page.route('https://api.github.com/**', (route) => {
      calls.push(route.request().url());
      return route.abort();
    });
    await page.goto('/');
    await page.getByRole('link', { name: '先看演示' }).click();
    const daily = page.locator('.abs-tree-row[title="daily/2026-10-18-01.md"]').first();
    const blog = page.locator('.abs-tree-row').filter({ hasText: 'note' }).first();
    await expect(blog).toBeVisible();
    await page.getByRole('button', { name: '切换到 Daybook' }).click();
    await expect(page.getByText('雨后的早市', { exact: true })).toBeVisible();
    await expect(blog).toHaveCount(0);
    await daily.click();
    await expect(page.locator('.cm-content')).toContainText('买了四个橘子');
    await page.reload();
    await expect(page.locator('.cm-content')).toContainText('买了四个橘子');
    const title = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' }).locator('input.abs-input').first();
    await title.fill('早市的橘子');
    await page.locator('.abs-stamp').click();
    await page.getByRole('button', { name: '确认盖章' }).click();
    await expect(page.getByText('已提交 · 1 个提交')).toBeVisible();
    await page.locator('.abs-tree-row[title="post/walks.mdx"]').first().click();
    const cap = page.getByRole('checkbox', { name: 'cap', exact: true });
    await expect(cap).toBeChecked();
    await page.locator('.abs-tree-row[title="pages/guestbook.md"]').first().click();
    await expect(page.locator('.cm-content')).toContainText('你最喜欢在哪条街上散步');
    await expect(cap).toHaveCount(0);
    await page.locator('.abs-topbar').getByRole('link', { name: '新建' }).click();
    await expect(page.getByRole('heading', { name: '新建什么？' })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: '看设置' }).click();
    await expect(page.getByRole('button', { name: /Frontmatter 字段/ })).toHaveCount(0);
    await page.getByRole('button', { name: '切换到 Astro 博客' }).click();
    await expect(blog).toBeVisible();
    await expect(daily).toHaveCount(0);
    await expect(page.getByRole('button', { name: /退出演示/ })).toBeVisible();
    await page.getByRole('button', { name: '切换到 Daybook' }).click();
    await daily.click();
    await expect(title).toHaveValue('早市的橘子');
    expect(calls).toEqual([]);
  });

  test('keeps demo active across navigation until explicit exit', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: '先看演示' }).click();
    const bar = page.locator('.abs-topbar');
    await bar.getByRole('link', { name: '设置' }).click();
    await expect(page).toHaveURL(/#\/settings$/);
    await page.reload();
    await bar.locator('.abs-brand').click();
    await expect(page.getByText('今天写点什么？')).toBeVisible();
    await page.getByRole('button', { name: /退出演示/ }).click();
    await expect(page).toHaveURL(/\/#\/setup$/);

    await page.goto('/#/?demo=1');
    await bar.getByRole('link', { name: '设置' }).click();
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(page.getByRole('button', { name: /退出演示/ })).toBeVisible();
  });

  test('opens the workbench, saves a note, and shows the in-memory receipt', async ({ page }) => {
    const githubCalls: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('api.github.com')) githubCalls.push(request.url());
    });

    await page.goto('/?demo=1');
    await expect(page.getByText('今天写点什么？')).toBeVisible();
    await expect(page.getByText('演示模式', { exact: false }).first()).toBeVisible();

    await page.locator('.abs-tree-row').filter({ hasText: 'note' }).first().click();
    await page.locator('.abs-tree-row').filter({ hasText: '便笺-Markdown-备忘单.md' }).click();
    await expect(page.locator('.cm-editor')).toBeVisible();
    await expect(page.locator('.abs-preview')).toBeVisible();

    const frontmatter = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' });
    const title = frontmatter.locator('input.abs-input').first();
    await title.fill('便笺：E2E 备忘单');
    await page.locator('.abs-stamp').click();
    await expect(page.getByRole('button', { name: '确认盖章' })).toBeVisible();
    await page.getByRole('button', { name: '确认盖章' }).click();
    await expect(page.getByText('已提交 · 1 个提交')).toBeVisible();

    // toast 右侧的 X 可以立即关闭提示，不必等自动消失。
    await page.getByRole('button', { name: '关闭提示' }).click();
    await expect(page.getByText('已提交 · 1 个提交')).toBeHidden();

    await page.locator('.abs-brand').click();
    await expect(page.getByText('已归档')).toBeVisible();
    await expect(page.locator('.abs-receipt')).toContainText('in-memory');
    expect(githubCalls).toEqual([]);
  });

  test('dashboard ranks the whole demo corpus by frontmatter date', async ({ page }) => {
    await page.goto('/?demo=1');

    const sheet = page.locator('.abs-sheet').filter({ hasText: '最近动过' });
    const rows = sheet.locator('ul button');
    await expect(rows.first()).toBeVisible();

    // 12 demo files, 3 hidden by the demo fixture's own exclusions.
    await expect(rows).toHaveCount(9);
    // 便笺-Markdown-备忘单 carries updated 2026-10-17, newer than every other seed.
    // A path-sliced 12-file sample would have skipped this ranking entirely.
    await expect(rows.first()).toContainText('便笺：Markdown 备忘单');
    await expect(sheet).toContainText('全库 9 篇');

    // 切到 date：归档页面修改的 date（2024-07-21 21:02）比备忘单的 20:10 新。
    const dateSort = sheet.getByRole('button', { name: 'date', exact: true });
    await dateSort.click();
    await expect(dateSort).toHaveAttribute('aria-pressed', 'true');
    await expect(rows.first()).toContainText('便笺：归档页面修改');
    await expect(rows.first()).toContainText('2024-07-21');
    // 9 篇不足一页，不显示加载更多。
    await expect(sheet.getByRole('button', { name: '加载更多' })).toHaveCount(0);

    const updatedSort = sheet.getByRole('button', { name: 'updated', exact: true });
    await updatedSort.click();
    await expect(updatedSort).toHaveAttribute('aria-pressed', 'true');
    await expect(rows.first()).toContainText('便笺：Markdown 备忘单');
  });

  test('collapses every settings section on a phone viewport and expands on demand', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/?demo=1#/settings');

    const sections = page.locator('section.abs-paper');
    await expect(sections).toHaveCount(9);
    for (let index = 0; index < 9; index += 1) {
      await expect(sections.nth(index)).toHaveAttribute('data-open', 'true');
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.locator('section.abs-paper[data-open="false"]')).toHaveCount(9);

    const contentSection = page.locator('section.abs-paper').filter({ hasText: '内容与排除' });
    const contentHeader = contentSection.getByRole('button', { name: /内容与排除/ });
    await expect(contentHeader).toHaveAttribute('aria-expanded', 'false');
    await contentHeader.click();
    await expect(contentHeader).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('label.abs-field').filter({ hasText: '根目录' }).locator('input')).toBeVisible();

    // 折叠时摘要仍在标题行，页面无横向滚动。
    await expect(page.locator('section.abs-paper').filter({ hasText: '本机文章缓存' })).toContainText('演示模式 · 仅内存');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test('adds a frontmatter field in settings and renders it in the editor', async ({ page }) => {
    await page.goto('/?demo=1#/settings');
    const fieldsSection = page.locator('section.abs-paper').filter({ hasText: 'Frontmatter 字段' });
    await expect(fieldsSection).toBeVisible();
    await fieldsSection.locator('button[aria-label="删除字段 draft"]').click();
    await fieldsSection.getByRole('button', { name: /添加字段/ }).click();
    await fieldsSection.locator('[data-field-row]').last().locator('input[placeholder="field_name"]').fill('subtitle');
    await page.getByRole('button', { name: '保存设置' }).click();
    await expect(page.getByText('设置已保存')).toBeVisible();

    await page.goto(
      '/?demo=1#/edit?path=src%2Fcontent%2Fblog%2Fnote%2F%E4%BE%BF%E7%AC%BA-Markdown-%E5%A4%87%E5%BF%98%E5%8D%95.md',
    );
    const frontmatter = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' });
    await expect(frontmatter.getByText('subtitle')).toBeVisible();
    await expect(frontmatter.getByText('1 个未知字段保留')).toBeVisible();
  });

  test('keeps frontmatter headers aligned and shows errors under the affected inputs', async ({ page }) => {
    await page.setViewportSize({ width: 556, height: 821 });
    await page.goto('/?demo=1#/settings');
    const section = page.locator('section.abs-paper').filter({ hasText: 'Frontmatter 字段' });
    const header = section.getByRole('button', { name: /Frontmatter 字段/ });
    const save = page.getByRole('button', { name: '保存设置' });
    const rows = section.locator('[data-field-row]');

    await header.click();
    for (const name of ['布尔', '布尔', 'publish_at?']) {
      await section.getByRole('button', { name: '添加字段' }).click();
      await rows.last().locator('input[placeholder="field_name"]').fill(name);
    }
    const dateRow = rows.last();
    await dateRow.getByLabel('字段 publish_at? 类型', { exact: true }).selectOption('date');
    await dateRow.getByLabel('默认值').fill('tomorrow');
    const expanded = rows.locator('button[aria-expanded="true"]');
    for (let index = 0; index < 3; index += 1) await expanded.first().click();
    await header.click();

    await save.click();
    await expect(header).toHaveAttribute('aria-expanded', 'true');

    const alerts = section.getByRole('alert');
    await expect(alerts).toHaveCount(3);
    await expect(section.locator('[data-field-row]').getByRole('alert')).toHaveCount(3);
    const duplicates = section.getByRole('group', { name: '布尔', exact: true });
    const firstToggle = duplicates.first().locator('button[aria-expanded]');
    const firstAlert = duplicates.first().getByRole('alert');
    await expect(firstToggle).toBeFocused();
    for (const viewport of [
      { width: 556, height: 821 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      const toggleBox = await firstToggle.boundingBox();
      const regularBox = await rows.first().locator('button[aria-expanded]').boundingBox();
      expect(toggleBox?.width).toBe(regularBox?.width);
      expect((await firstAlert.boundingBox())?.y).toBeGreaterThanOrEqual((toggleBox?.y ?? 0) + (toggleBox?.height ?? 0));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    for (const row of await duplicates.all()) {
      const alert = row.getByRole('alert');
      await expect(alert.locator('li')).toHaveCount(2);
      await expect(alert.getByText('字段名只能包含字母', { exact: false })).toHaveCount(1);
      await expect(alert.getByText('字段名 布尔 重复', { exact: true })).toHaveCount(1);
      await expect(row.locator('button[aria-expanded]')).toHaveAccessibleDescription(/字段名 布尔 重复/);
      await row.locator('button[aria-expanded]').click();
      await expect(row.locator('input[placeholder="field_name"]')).toHaveAttribute('aria-invalid', 'true');
    }
    await expect(rows.first().locator('button[aria-expanded]')).not.toHaveAttribute('aria-describedby');

    const names = duplicates.locator('input[placeholder="field_name"][aria-invalid="true"]');
    await names.first().fill('is_featured');
    await expect(alerts).toHaveCount(2);
    await expect(names).toHaveCount(1);
    await names.first().fill('is_pinned');
    await expect(alerts).toHaveCount(1);

    await dateRow.locator('button[aria-expanded]').click();
    const dateName = dateRow.locator('input[placeholder="field_name"]');
    const defaultValue = dateRow.getByLabel('默认值');
    await expect(dateName).toHaveAccessibleDescription(/字段名只能包含字母/);
    await expect(defaultValue).toHaveAttribute('aria-invalid', 'true');
    await expect(defaultValue).toHaveAccessibleDescription(/默认值不是有效的 date/);
    const nameIssue = dateRow.getByRole('alert').filter({ hasText: '字段名只能包含字母' });
    const defaultIssue = dateRow.getByRole('alert').filter({ hasText: '默认值不是有效的 date' });
    const nameBox = await dateName.boundingBox();
    const defaultBox = await defaultValue.boundingBox();
    expect((await nameIssue.boundingBox())?.y).toBeGreaterThan((nameBox?.y ?? 0) + (nameBox?.height ?? 0));
    expect((await defaultIssue.boundingBox())?.y).toBeGreaterThan((defaultBox?.y ?? 0) + (defaultBox?.height ?? 0));
    await expect(dateRow.locator('li')).toHaveCount(2);
    await dateName.fill('publish_at');
    await defaultValue.fill('2026-12-09');
    await expect(alerts).toHaveCount(0);
    await expect(section.locator('[aria-invalid="true"]')).toHaveCount(0);
    await save.click();
    await expect(page.getByText('设置已保存')).toBeVisible();
  });

  for (const fixPrevious of [false, true]) {
    test(`defers new field validation after a failed save (${fixPrevious ? 'previous error fixed' : 'previous error remains'})`, async ({
      page,
    }) => {
      await page.goto('/?demo=1#/settings');
      const section = page.locator('section.abs-paper').filter({ hasText: 'Frontmatter 字段' });
      const add = section.getByRole('button', { name: '添加字段' });
      const save = page.getByRole('button', { name: '保存设置' });
      const rows = section.locator('[data-field-row]');
      const alerts = section.getByRole('alert');
      const nameInput = 'input[placeholder="field_name"]';

      await add.click();
      const previousIndex = (await rows.count()) - 1;
      const previous = rows.nth(previousIndex);
      await previous.locator(nameInput).fill('publish_at');
      await previous.getByLabel('字段 publish_at 类型').selectOption('date');
      await previous.getByLabel('默认值').fill('tomorrow');
      await save.click();
      await expect(previous.getByLabel('默认值')).toHaveAttribute('aria-invalid', 'true');
      if (fixPrevious) await previous.getByLabel('默认值').fill('2026-12-09');

      await add.click();
      await expect(rows.last().locator(nameInput)).toBeVisible();
      await expect(rows.last().locator(nameInput)).not.toHaveAttribute('aria-invalid');
      await expect(alerts).toHaveCount(fixPrevious ? 0 : 1);
      await rows.last().locator(nameInput).fill('publish_at');
      await expect(previous.locator(nameInput)).not.toHaveAttribute('aria-invalid');
      await expect(rows.last().locator(nameInput)).not.toHaveAttribute('aria-invalid');
      await expect(alerts).toHaveCount(fixPrevious ? 0 : 1);

      if (!fixPrevious) await rows.last().locator(nameInput).fill('');
      await rows
        .last()
        .getByRole('button', { name: /拖动字段/ })
        .press('ArrowUp');
      const movedName = rows.nth(previousIndex).locator(nameInput);
      await expect(movedName).toHaveValue(fixPrevious ? 'publish_at' : '');
      await expect(movedName).not.toHaveAttribute('aria-invalid');
      if (!fixPrevious) await expect(rows.last().getByLabel('默认值')).toHaveAttribute('aria-invalid', 'true');

      await save.click();
      await expect(rows.nth(previousIndex).getByRole('alert')).toContainText(
        fixPrevious ? '字段名 publish_at 重复' : '字段名不能为空',
      );
      await expect(movedName).toHaveAttribute('aria-invalid', 'true');
      if (fixPrevious) await expect(rows.last().locator(nameInput)).toHaveAttribute('aria-invalid', 'true');

      await movedName.fill('is_featured');
      if (!fixPrevious) await rows.last().getByLabel('默认值').fill('2026-12-09');
      await expect(alerts).toHaveCount(0);
      await save.click();
      await expect(page.getByText('设置已保存')).toBeVisible();
    });
  }

  test('clears a frontmatter default when its input switches between text and number', async ({ page }) => {
    await page.goto('/?demo=1#/settings');
    const section = page.locator('section.abs-paper').filter({ hasText: 'Frontmatter 字段' });
    await section.getByRole('button', { name: '添加字段' }).click();
    const row = section.locator('[data-field-row]').last();
    await row.locator('input[placeholder="field_name"]').fill('publish_value');
    const type = row.getByLabel('字段 publish_value 类型');
    const defaultValue = row.getByLabel('默认值');
    const save = page.getByRole('button', { name: '保存设置' });

    await defaultValue.fill('2026-12-10');
    await type.selectOption('date');
    await expect(defaultValue).toHaveValue('2026-12-10');
    await type.selectOption('number');
    await expect(defaultValue).toHaveAttribute('type', 'number');
    await expect(defaultValue).toHaveValue('');
    await save.click();
    await expect(page.getByText('设置已保存')).toBeVisible();
    await page.getByRole('button', { name: '关闭提示' }).click();

    await defaultValue.fill('42');
    await type.selectOption('string');
    await expect(defaultValue).toHaveAttribute('type', 'text');
    await expect(defaultValue).toHaveValue('');
    await save.click();
    await expect(page.getByText('设置已保存')).toBeVisible();
    await page.reload();
    await row.locator('button[aria-expanded]').click();
    await expect(defaultValue).toHaveValue('');
  });

  test('packs boolean fields across the available width and keeps full-width fields on their own row', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/?demo=1#/settings');
    const section = page.locator('section.abs-paper').filter({ hasText: 'Frontmatter 字段' });
    for (const name of ['pin_to_top', 'hide_from_search', 'exclude_from_home_feed_when_published']) {
      await section.getByRole('button', { name: '添加字段' }).click();
      const row = section.locator('[data-field-row]').last();
      await row.locator('input[placeholder="field_name"]').fill(name);
      await row.getByLabel(`字段 ${name} 类型`).selectOption('boolean');
      if (name === 'pin_to_top') await row.getByLabel('描述').fill('在文章列表中置顶显示');
      if (name === 'exclude_from_home_feed_when_published') await row.getByLabel('独占一行').check();
    }
    await page.getByRole('button', { name: '保存设置' }).click();
    await expect(page.getByText('设置已保存')).toBeVisible();
    await page.getByRole('button', { name: '关闭提示' }).click();

    await page.goto(
      '/?demo=1#/edit?path=src%2Fcontent%2Fblog%2Fnote%2F%E4%BE%BF%E7%AC%BA-Markdown-%E5%A4%87%E5%BF%98%E5%8D%95.md',
    );
    const frontmatter = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' });
    const draft = frontmatter.getByRole('checkbox', { name: 'draft', exact: true });
    const pin = frontmatter.getByRole('checkbox', { name: 'pin_to_top' });
    const hide = frontmatter.getByRole('checkbox', { name: 'hide_from_search' });
    const full = frontmatter.getByRole('checkbox', { name: 'exclude_from_home_feed_when_published' });
    await expect(pin).toHaveAccessibleDescription('在文章列表中置顶显示');

    const labelTop = (checkbox: typeof draft) =>
      checkbox.evaluate((input) => input.closest('label')?.getBoundingClientRect().top);
    expect(await labelTop(draft)).toBe(await labelTop(hide));
    expect(await labelTop(full)).toBeGreaterThan((await labelTop(hide)) ?? 0);

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await labelTop(draft)).toBe(await labelTop(pin));
    expect(await labelTop(hide)).toBeGreaterThan((await labelTop(pin)) ?? 0);
    await page.setViewportSize({ width: 320, height: 800 });
    expect(await labelTop(pin)).toBeGreaterThan((await labelTop(draft)) ?? 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await frontmatter.getByText('pin_to_top', { exact: true }).click();
    await expect(pin).toBeChecked();
    await pin.press('Space');
    await expect(pin).not.toBeChecked();
  });

  test('adds a text field with a default, full width, and keyboard reordering', async ({ page }) => {
    await page.goto('/?demo=1#/settings');
    const fieldsSection = page.locator('section.abs-paper').filter({ hasText: 'Frontmatter 字段' });
    await fieldsSection.getByRole('button', { name: /添加字段/ }).click();
    const row = fieldsSection.locator('[data-field-row]').last();
    await row.locator('input[placeholder="field_name"]').fill('summary');
    await row.getByLabel('字段 summary 类型').selectOption('text');

    const defaultValue = row.getByRole('textbox', { name: '默认值' });
    await defaultValue.fill('第一行\n第二行');
    await expect(row.getByRole('checkbox', { name: '独占一行' })).toBeChecked();

    const handle = row.getByRole('button', { name: '拖动字段 summary 排序' });
    await handle.focus();
    await handle.press('ArrowUp');
    await expect(fieldsSection.locator('[data-field-row]').nth(6)).toContainText('summary');

    await page.getByRole('button', { name: '保存设置' }).click();
    await expect(page.getByText('设置已保存')).toBeVisible();

    await page.goto('/?demo=1');
    await page.getByRole('button', { name: '新建文章' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input.abs-input').first().fill('文本默认值');
    await dialog.getByRole('button', { name: '开始起草' }).click();

    const frontmatter = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' });
    const summary = frontmatter.locator('label.abs-field').filter({ hasText: 'summary' });
    await expect(summary.locator('textarea')).toHaveValue('第一行\n第二行');
    await expect(summary).toHaveClass(/sm:col-span-2/);
  });

  test('configures descriptions, enums, and fills dates from the form', async ({ page }) => {
    await page.goto('/?demo=1#/settings');
    const fieldsSection = page.locator('section.abs-paper').filter({ hasText: 'Frontmatter 字段' });

    const titleRow = fieldsSection.locator('[data-field-row]').first();
    await titleRow.locator('button[aria-expanded]').click();
    await titleRow.getByLabel('描述').fill('文章标题说明');

    const updatedRow = fieldsSection.locator('[data-field-row]').nth(2);
    await updatedRow.locator('button[aria-expanded]').click();
    await updatedRow.getByLabel('字段 updated 类型').selectOption('date');

    await fieldsSection.getByRole('button', { name: /添加字段/ }).click();
    const statusRow = fieldsSection.locator('[data-field-row]').last();
    await statusRow.locator('input[placeholder="field_name"]').fill('status');
    await statusRow.getByLabel('字段 status 类型').selectOption('enum');
    const statusOptions = statusRow.getByLabel('候选值');
    await statusOptions.click();
    await page.keyboard.type('in progress');
    await page.keyboard.press('Enter');
    await page.keyboard.type('live');
    await statusRow.getByLabel('默认值').selectOption('in progress');

    await fieldsSection.getByRole('button', { name: /添加字段/ }).click();
    const flagsRow = fieldsSection.locator('[data-field-row]').last();
    await flagsRow.locator('input[placeholder="field_name"]').fill('flags');
    await flagsRow.getByLabel('字段 flags 类型').selectOption('enum-list');
    const flagOptions = flagsRow.getByLabel('候选值');
    await flagOptions.click();
    await page.keyboard.type('a');
    await page.keyboard.press('Enter');
    await page.keyboard.type('b');

    await page.getByRole('button', { name: '保存设置' }).click();
    await expect(page.getByText('设置已保存')).toBeVisible();

    await page.goto(
      '/?demo=1#/edit?path=src%2Fcontent%2Fblog%2Fnote%2F%E4%BE%BF%E7%AC%BA-Markdown-%E5%A4%87%E5%BF%98%E5%8D%95.md',
    );
    const frontmatter = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' });
    await expect(frontmatter.getByText('文章标题说明')).toBeVisible();

    const status = frontmatter.getByLabel('status');
    await expect(status).toHaveValue('');
    await status.selectOption('live');

    const flags = frontmatter.locator('fieldset.abs-field').filter({ hasText: 'flags' });
    await flags.getByRole('checkbox', { name: 'a' }).check();

    const dateInput = frontmatter.getByLabel('date', { exact: true });
    await dateInput.locator('..').getByRole('button', { name: '填入当前时间' }).click();
    await expect(dateInput).toHaveValue(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

    const updatedInput = frontmatter.getByLabel('updated', { exact: true });
    await updatedInput.locator('..').getByRole('button', { name: '填入当前时间' }).click();
    await expect(updatedInput).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);

    await page.locator('.abs-stamp').click();
    await page.getByRole('button', { name: '确认盖章' }).click();
    await expect(page.getByText('已提交 · 1 个提交')).toBeVisible();
    await expect(status).toHaveValue('live');
    await expect(flags.getByRole('checkbox', { name: 'a' })).toBeChecked();
  });

  test('persists the index concurrency setting', async ({ page }) => {
    await page.goto('/?demo=1#/settings');
    const concurrency = page.locator('label.abs-field').filter({ hasText: '索引并发' }).locator('input');
    await expect(concurrency).toHaveValue('3');
    await concurrency.fill('6');
    await page.getByRole('button', { name: '保存设置' }).click();
    await expect(page.getByText('设置已保存')).toBeVisible();

    await page.reload();
    await expect(page.locator('label.abs-field').filter({ hasText: '索引并发' }).locator('input')).toHaveValue('6');
  });

  test('edits the whole file in source mode and keeps the frontmatter intact', async ({ page }) => {
    await page.goto('/?demo=1');
    await page.locator('.abs-tree-row').filter({ hasText: 'note' }).first().click();
    await page.locator('.abs-tree-row').filter({ hasText: '便笺-Markdown-备忘单.md' }).click();
    await expect(page.locator('.cm-editor')).toBeVisible();

    const frontmatter = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' });
    await frontmatter.locator('input.abs-input').first().fill('源文件标题');

    // 表单里未保存的改动会带进源文件。
    await page.getByRole('button', { name: '源文件' }).click();
    await expect(frontmatter).toHaveCount(0);
    await expect(page.locator('.cm-content')).toContainText('title: 源文件标题');

    // 直接改写整份文件：frontmatter、未知字段与正文一起写。
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+a');
    for (const line of [
      '---',
      "title: '源文件改写'",
      "date: '2024-07-21 20:10:28'",
      'custom_key: keep',
      '---',
      '',
      '源文件正文',
    ]) {
      await page.keyboard.type(line);
      await page.keyboard.press('Enter');
    }

    // 切回表单：字段与未知字段都来自源文件。
    await page.getByRole('button', { name: '表单' }).click();
    await expect(frontmatter.locator('input.abs-input').first()).toHaveValue('源文件改写');
    await expect(frontmatter.getByText('1 个未知字段保留')).toBeVisible();
    await expect(page.locator('.abs-preview')).toContainText('源文件正文');

    await page.locator('.abs-stamp').click();
    await page.getByRole('button', { name: '确认盖章' }).click();
    await expect(page.getByText('已提交 · 1 个提交')).toBeVisible();
  });

  test('creates a new article locally and commits it only on save', async ({ page }) => {
    await page.goto('/?demo=1');
    await page.getByRole('button', { name: '新建文章' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input.abs-input').first().fill('E2E 新建稿');
    await dialog.getByRole('button', { name: '开始起草' }).click();

    await expect(page).toHaveURL(/new=1/);
    await expect(page.getByText('未提交').first()).toBeVisible();
    await expect(page.locator('.cm-editor')).toBeVisible();
    await expect(page.getByText('新文件 · 保存时创建')).toBeVisible();

    await page.locator('.abs-stamp').click();
    await expect(page.getByRole('button', { name: '确认创建' })).toBeVisible();
    await page.getByRole('button', { name: '确认创建' }).click();
    await expect(page.getByText('已创建并提交 · 1 个提交')).toBeVisible();
    await expect(page).not.toHaveURL(/new=1/);

    await page.locator('.abs-brand').click();
    await expect(page.locator('.abs-receipt')).toContainText('create: src/E2E-新建稿.md');
    await expect(page.locator('.abs-tree-row').filter({ hasText: 'E2E-新建稿.md' })).toBeVisible();
  });

  test('hides the title input when the configured title is optional', async ({ page }) => {
    await page.goto('/?demo=1#/settings');
    const fieldsSection = page.locator('section.abs-paper').filter({ hasText: 'Frontmatter 字段' });
    const titleRow = fieldsSection.locator('[data-field-row]').first();
    await titleRow.locator('button[aria-expanded]').click();
    await titleRow.getByRole('checkbox').first().uncheck();
    const commitSection = page.locator('section.abs-paper').filter({ hasText: '提交消息' });
    await commitSection.locator('input.abs-input').nth(0).fill('create: {title} @ {path}');
    await page.getByRole('button', { name: '保存设置' }).click();
    await expect(page.getByText('设置已保存')).toBeVisible();

    await page.goto('/?demo=1');
    await page.getByRole('button', { name: '新建文章' }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('label.abs-field').filter({ hasText: '标题' })).toHaveCount(0);
    const filename = dialog.locator('label.abs-field').filter({ hasText: '文件名' }).locator('input');
    await expect(filename).toHaveAttribute('aria-required', 'true');

    await dialog.getByRole('button', { name: '开始起草' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('文件名不能为空');

    await filename.fill('无标题稿');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByText('src/无标题稿.md', { exact: true })).toBeVisible();
    await expect(dialog.locator('code')).toHaveText('create: 无标题稿 @ src/无标题稿.md');
    await dialog.getByRole('button', { name: '开始起草' }).click();

    await expect(page).toHaveURL(/new=1/);
    await expect(page.locator('.cm-editor')).toBeVisible();
    await page.getByRole('button', { name: '源文件' }).click();
    await expect(page.locator('.cm-content')).not.toContainText('title:');
    await expect(page.locator('.cm-content')).toContainText('date:');
    await expect(page.locator('.cm-content')).toContainText('draft: true');
  });

  test('accepts .mdx and preserves manually typed filename characters', async ({ page }) => {
    await page.goto('/?demo=1');
    await page.getByRole('button', { name: '新建文章' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input.abs-input').first().fill('手动命名');
    const filename = dialog.locator('label.abs-field').filter({ hasText: '文件名' }).locator('input');

    await filename.fill('我的 笔记.mdx');
    await expect(dialog.getByText('src/我的 笔记.mdx', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('status')).toHaveCount(0);

    await dialog.getByRole('button', { name: '开始起草' }).click();
    await expect(page).toHaveURL(/new=1/);
    await expect(page.locator('.cm-editor')).toBeVisible();

    await page.locator('.abs-stamp').click();
    await page.getByRole('button', { name: '确认创建' }).click();
    await expect(page.getByText('已创建并提交 · 1 个提交')).toBeVisible();

    await page.locator('.abs-brand').click();
    await expect(page.locator('.abs-receipt')).toContainText('create: src/我的 笔记.mdx');
    await expect(page.locator('.abs-tree-row').filter({ hasText: '我的 笔记.mdx' })).toBeVisible();
  });

  test('keeps unsupported suffixes, warns, and still creates the typed name', async ({ page }) => {
    await page.goto('/?demo=1');
    await page.getByRole('button', { name: '新建文章' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input.abs-input').first().fill('后缀测试');
    const filename = dialog.locator('label.abs-field').filter({ hasText: '文件名' }).locator('input');

    await filename.fill('note.txt');
    await expect(dialog.getByText('src/note.txt', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('status')).toContainText('note.txt');
    await expect(dialog.getByRole('alert')).toHaveCount(0);

    await filename.fill('note.md');
    await expect(dialog.getByRole('status')).toHaveCount(0);

    await filename.fill('note.txt');
    await dialog.getByRole('button', { name: '开始起草' }).click();
    await expect(page).toHaveURL(/new=1/);
    await expect(page).toHaveURL(/note\.txt(?:&|$)/);
    await expect(page).not.toHaveURL(/note\.txt\.md/);
    await expect(page.locator('.cm-editor')).toBeVisible();

    // 非 .md/.mdx 按纯文本编辑：没有 frontmatter 纸、预览或表单/源文件切换。
    await expect(page.getByText('plain · 纯文本')).toBeVisible();
    await expect(page.locator('.cm-content')).not.toContainText('title:');
    await expect(page.locator('.cm-content')).not.toContainText('---');
    await expect(page.getByText('预览 · 实时')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '源文件', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '表单', exact: true })).toHaveCount(0);

    // 真正保存一次，确认落盘路径就是 note.txt，而不是补成 note.txt.md。
    await page.locator('.abs-stamp').click();
    await page.getByRole('button', { name: '确认创建' }).click();
    await expect(page.getByText('已创建并提交 · 1 个提交')).toBeVisible();
    await page.locator('.abs-brand').click();
    await expect(page.locator('.abs-receipt')).toContainText('create: src/note.txt');
    await expect(page.locator('.abs-receipt')).not.toContainText('note.txt.md');
  });

  test('rejects invalid manual filenames and keeps the dialog open', async ({ page }) => {
    await page.goto('/?demo=1');
    await page.getByRole('button', { name: '新建文章' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input.abs-input').first().fill('非法名测试');
    const filename = dialog.locator('label.abs-field').filter({ hasText: '文件名' }).locator('input');

    const invalidNames = [
      ['a/b.md', '目录'],
      ['CON.md', '保留名称'],
      ['note?.md', '不能包含这些字符'],
      ['note.', '不能以点'],
    ] as const;
    for (const [value, message] of invalidNames) {
      await filename.fill(value);
      // 不再等点击「开始起草」：输入非法名称时立即显示 alert。
      await expect(dialog.getByRole('alert')).toContainText(message);
      await dialog.getByRole('button', { name: '开始起草' }).click();
      await expect(dialog).toBeVisible();
      await expect(page).not.toHaveURL(/new=1/);
    }

    await filename.fill('合法 名字.md');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByText('src/合法 名字.md', { exact: true })).toBeVisible();
  });

  test('requires a separate confirmation to overwrite a move target on a narrow screen', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const from = 'src/content/blog/note/便笺-Markdown-备忘单.md';
    const to = 'src/pages/about.md';
    await page.goto(`/?demo=1#/edit?path=${encodeURIComponent(from)}`);
    const title = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' }).locator('input.abs-input').first();
    await title.fill('Local move');
    const dialog = page.getByRole('dialog');
    const cancel = dialog.getByRole('button', { name: '取消' });
    for (const accept of [false, true]) {
      await page.getByRole('button', { name: '移动', exact: true }).click();
      await dialog.locator('input.abs-input').fill(to);
      await dialog.getByRole('button', { name: '移动并提交' }).click();
      const warning = dialog.getByRole('alert');
      await expect(warning).toContainText(from);
      await expect(warning).toContainText(to);
      await dialog.getByRole('button', { name: '覆盖目标并移动' }).click();
      await expect(cancel).toBeFocused();
      await expect(dialog.locator('input.abs-input')).toBeDisabled();
      const confirm = dialog.getByRole('button', { name: '确认移动并提交' });
      await expect(confirm).toBeVisible();
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await confirm.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      if (!accept) {
        await cancel.click();
        await expect(title).toHaveValue('Local move');
        await expect(page).toHaveURL(new RegExp(encodeURIComponent(from)));
      } else {
        await confirm.click();
        await expect(page).toHaveURL(new RegExp(encodeURIComponent(to)));
        await expect(title).toHaveValue('Local move');
      }
    }
  });

  test('moves directly with toast feedback and keeps errors inside the dialog', async ({ page }) => {
    await page.goto(
      '/?demo=1#/edit?path=src%2Fcontent%2Fblog%2Fnote%2F%E4%BE%BF%E7%AC%BA-Markdown-%E5%A4%87%E5%BF%98%E5%8D%95.md',
    );
    await expect(page.locator('.cm-editor')).toBeVisible();
    await page.getByRole('button', { name: '移动', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('移动 / 重命名')).toBeVisible();

    const target = dialog.locator('input.abs-input');
    await expect(target).toHaveValue('src/content/blog/note/便笺-Markdown-备忘单.md');
    await target.fill('src/pages/about.md');
    // 冲突时可修改目标，原有覆盖选项立即失效。
    await dialog.getByRole('button', { name: '移动并提交' }).click();
    await expect(dialog.getByText('确认移动并提交？')).toHaveCount(0);
    await expect(dialog.getByRole('alert')).toContainText('目标路径已存在。');
    await expect(dialog.getByRole('button', { name: '覆盖目标并移动' })).toBeVisible();

    await target.fill('src/content/blog/note/E2E-移动稿.md');
    await dialog.getByRole('button', { name: '移动并提交' }).click();
    await expect(page.getByText('已移动并提交')).toBeVisible();
    await expect(page).toHaveURL(/path=src%2Fcontent%2Fblog%2Fnote%2FE2E-/);
  });

  test('switches an invalid form to source without blocking and leaves invalid fields empty', async ({ page }) => {
    await page.goto(
      '/?demo=1#/edit?path=src%2Fcontent%2Fblog%2Fnote%2F%E4%BE%BF%E7%AC%BA-Markdown-%E5%A4%87%E5%BF%98%E5%8D%95.md',
    );
    await expect(page.locator('.cm-editor')).toBeVisible();
    const frontmatter = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' });
    const title = frontmatter.locator('input.abs-input').first();
    await title.fill('');

    await page.getByRole('button', { name: '源文件' }).click();
    await expect(page.getByRole('button', { name: '源文件' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '表单里有无效字段' })).toHaveCount(0);

    await page.getByRole('button', { name: '表单' }).click();
    await expect(frontmatter.locator('input.abs-input').first()).toHaveValue('');
  });

  test('keeps several autosaved drafts and suppresses the leave prompt after an explicit save', async ({ page }) => {
    await page.goto('/?demo=1');

    const autosaveNewDraft = async (title: string, marker: string): Promise<void> => {
      await page.getByRole('button', { name: '新建文章' }).first().click();
      const dialog = page.getByRole('dialog');
      await dialog.locator('input.abs-input').first().fill(title);
      await dialog.getByRole('button', { name: '开始起草' }).click();
      await expect(page.locator('.cm-editor')).toBeVisible();
      await page.locator('.cm-content').click();
      await page.keyboard.press('Control+End');
      await page.keyboard.type(marker);
      // 新稿没有「保存草稿」按钮，草稿由自动保存写入。
      await expect(page.getByText('本机草稿已保存', { exact: false })).toBeVisible({ timeout: 10_000 });
      await page.locator('.abs-brand').click();
      await answerConfirm(page, '离开');
      await expect(page.getByText('今天写点什么？')).toBeVisible();
    };

    await autosaveNewDraft('草稿甲', '正文甲');
    // 第二篇直接开始：上一篇会自动存入草稿箱，不再弹 existingDraft 确认。
    await autosaveNewDraft('草稿乙', '正文乙');

    // 「最近动过」切换成草稿箱，两篇新稿都在。
    await page
      .getByRole('button', { name: /草稿箱/ })
      .first()
      .click();
    const sheet = page.locator('.abs-sheet');
    await expect(sheet.getByRole('heading', { name: '草稿箱' })).toBeVisible();
    await expect(sheet.getByText('草稿甲', { exact: true })).toBeVisible();
    await expect(sheet.getByText('草稿乙', { exact: true })).toBeVisible();
    await expect(sheet.locator('ul li')).toHaveCount(2);

    for (const target of ['.abs-brand', '.abs-topbar']) {
      await page.locator(target).click({ position: { x: 6, y: 20 } });
      await expect(sheet.getByRole('heading', { name: '最近动过' })).toBeVisible();
      await page
        .getByRole('button', { name: /草稿箱/ })
        .first()
        .click();
      await expect(sheet.locator('ul li')).toHaveCount(2);
    }

    // 从草稿箱打开时保留「保存草稿」；保存后离开不再确认。
    await sheet.getByText('草稿甲', { exact: true }).click();
    await expect(page).toHaveURL(/draft=1/);
    await expect(page.locator('.cm-editor')).toBeVisible();
    const saveDraft = page.getByRole('button', { name: '保存草稿' });
    await expect(saveDraft).toBeVisible();
    await saveDraft.click();
    await expect(page.getByText('已存入本机草稿箱').first()).toBeVisible();
    await page.locator('.abs-brand').click();
    await expect(page.getByText('今天写点什么？')).toBeVisible();
    await expect(page.locator('[data-abs-confirm]')).toHaveCount(0);

    // 重新打开甲：恢复正文，再盖章提交。
    await page
      .getByRole('button', { name: /草稿箱/ })
      .first()
      .click();
    await sheet.getByText('草稿甲', { exact: true }).click();
    await expect(page).toHaveURL(/draft=1/);
    await expect(page.locator('.cm-editor')).toBeVisible();
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await expect(page.locator('.cm-content')).toContainText('正文甲');
    const frontmatter = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' });
    await expect(frontmatter.locator('input.abs-input').first()).toHaveValue('草稿甲');

    await page.locator('.abs-stamp').click();
    await page.getByRole('button', { name: '确认创建' }).click();
    await expect(page.getByText('已创建并提交 · 1 个提交')).toBeVisible();

    // 提交后甲从草稿箱移除，乙还在。
    await page.locator('.abs-brand').click();
    await page
      .getByRole('button', { name: /草稿箱/ })
      .first()
      .click();
    await expect(sheet.getByText('草稿乙', { exact: true })).toBeVisible();
    await expect(sheet.getByText('草稿甲', { exact: true })).toHaveCount(0);
    await expect(sheet.locator('ul li')).toHaveCount(1);

    // 删除最后一篇后回到空状态：确认条只删本机草稿，取消则保持原样。
    await sheet.getByRole('button', { name: '从草稿箱删除：草稿乙' }).click();
    await answerConfirm(page, '取消');
    await expect(sheet.getByText('草稿乙', { exact: true })).toBeVisible();

    await sheet.getByRole('button', { name: '从草稿箱删除：草稿乙' }).click();
    await answerConfirm(page, '删除草稿');
    await expect(page.getByText('已从草稿箱删除')).toBeVisible();
    await expect(page.getByText('草稿箱是空的')).toBeVisible();
  });

  test('lists an autosave draft in the draft box', async ({ page }) => {
    await page.goto('/?demo=1');
    await page.locator('.abs-tree-row').filter({ hasText: 'note' }).first().click();
    await page.locator('.abs-tree-row').filter({ hasText: '便笺-Markdown-备忘单.md' }).click();
    await expect(page.locator('.cm-editor')).toBeVisible();

    const frontmatter = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' });
    await frontmatter.locator('input.abs-input').first().fill('自动保存也是草稿');
    await expect(page.getByText('本机草稿已保存', { exact: false })).toBeVisible({ timeout: 10_000 });

    await page.locator('.abs-brand').click();
    await answerConfirm(page, '离开');
    await expect(page.getByText('今天写点什么？')).toBeVisible();
    await page
      .getByRole('button', { name: /草稿箱/ })
      .first()
      .click();

    const sheet = page.locator('.abs-sheet');
    await expect(sheet.getByText('自动保存也是草稿', { exact: true })).toBeVisible();
    await expect(sheet.getByText('自动保存', { exact: true })).toBeVisible();

    // 点进草稿箱条目等于恢复本机草稿，而不是打开远端旧内容。
    await sheet.getByText('自动保存也是草稿', { exact: true }).click();
    await expect(page).toHaveURL(/draft=1/);
    const restoredTitle = page
      .locator('section.abs-paper')
      .filter({ hasText: 'FRONTMATTER' })
      .locator('input.abs-input')
      .first();
    await expect(restoredTitle).toHaveValue('自动保存也是草稿');
  });

  test('renders {title} in create and update commit templates', async ({ page }) => {
    await page.goto('/?demo=1#/settings');
    const commitSection = page.locator('section.abs-paper').filter({ hasText: '提交消息' });
    const templates = commitSection.locator('input.abs-input');
    await templates.nth(0).fill('create: {title} @ {path}');
    await templates.nth(1).fill('update: {title} @ {path}');
    await page.getByRole('button', { name: '保存设置' }).click();
    await expect(page.getByText('设置已保存')).toBeVisible();

    await page.goto('/?demo=1');
    await page.getByRole('button', { name: '新建文章' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input.abs-input').first().fill('E2E 标题占位符');
    await dialog.getByRole('button', { name: '开始起草' }).click();
    await page.locator('.abs-stamp').click();
    await page.getByRole('button', { name: '确认创建' }).click();
    await expect(page.getByText('已创建并提交 · 1 个提交')).toBeVisible();

    await page.locator('.abs-brand').click();
    await expect(page.locator('.abs-receipt')).toContainText('create: E2E 标题占位符 @ src/E2E-标题占位符.md');
  });

  test('switches appearance between system, day and night, and persists the choice', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/?demo=1#/settings');
    const appearance = page.locator('section.abs-paper').filter({ hasText: '外观' });
    await expect(appearance).toBeVisible();

    // 默认跟随系统：系统为深色时直接是夜。
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');

    await appearance.getByRole('button', { name: '昼', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'day');
    await expect(appearance.getByText('当前昼')).toBeVisible();

    // 手动选择覆盖系统，并在刷新后保持。
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'day');

    await page.getByRole('button', { name: '跟随系统', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');
  });

  test('restores a form draft after reload, then clears it on save', async ({ page }) => {
    page.on('dialog', (dialog) => void dialog.accept());
    await page.emulateMedia({ colorScheme: 'dark' });

    await page.goto('/?demo=1');
    await page.locator('.abs-tree-row').filter({ hasText: 'note' }).first().click();
    await page.locator('.abs-tree-row').filter({ hasText: '便笺-Markdown-备忘单.md' }).click();
    await expect(page.locator('.cm-editor')).toBeVisible();

    const frontmatter = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' });
    const title = frontmatter.locator('input.abs-input').first();
    await title.fill('本机草稿标题');
    await expect(page.getByText('本机草稿已保存', { exact: false })).toBeVisible({ timeout: 10_000 });

    await page.reload();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByText('发现未保存的草稿')).toBeVisible({ timeout: 15_000 });
    await dialog.getByRole('button', { name: '稍后' }).click();
    await expect(page.getByText('本机有一份未保存的草稿', { exact: false }).first()).toBeVisible();
    await page.getByRole('button', { name: '恢复', exact: true }).click();

    await expect(frontmatter.locator('input.abs-input').first()).toHaveValue('本机草稿标题');
    await expect(page.getByText('未保存').first()).toBeVisible();
    await expect(page.getByText('保存前不会提交；确认后再盖章。')).toBeVisible();
    for (const token of await tokenContrast(page, 'success')) {
      expect(token.ratio, token.color).toBeGreaterThanOrEqual(4.5);
    }

    await page.locator('.abs-stamp').click();
    await expect(page.getByRole('button', { name: '确认盖章' })).toBeVisible();
    await page.getByRole('button', { name: '确认盖章' }).click();
    await expect(page.getByText('已提交 · 1 个提交')).toBeVisible();

    await page.reload();
    await expect(page.locator('.cm-editor')).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
  });

  test('restores a source-mode draft and keeps the source view', async ({ page }) => {
    page.on('dialog', (dialog) => void dialog.accept());

    await page.goto('/?demo=1');
    await page.locator('.abs-tree-row').filter({ hasText: 'note' }).first().click();
    await page.locator('.abs-tree-row').filter({ hasText: '便笺-Markdown-备忘单.md' }).click();
    await expect(page.locator('.cm-editor')).toBeVisible();

    await page.getByRole('button', { name: '源文件' }).click();
    await expect(page.getByRole('button', { name: '源文件' })).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\n源文件草稿标记');
    await expect(page.getByText('本机草稿已保存', { exact: false })).toBeVisible({ timeout: 10_000 });

    await page.reload();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByText('发现未保存的草稿')).toBeVisible({ timeout: 15_000 });
    await dialog.getByRole('button', { name: '恢复草稿' }).click();

    await expect(page.getByRole('button', { name: '源文件' })).toHaveAttribute('aria-pressed', 'true');
    // CodeMirror 只渲染可见行；跳到文末让打字标记进入 DOM 再断言。
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await expect(page.locator('.cm-content')).toContainText('源文件草稿标记');
  });

  test('discards a local draft and does not ask again', async ({ page }) => {
    page.on('dialog', (dialog) => void dialog.accept());

    await page.goto('/?demo=1');
    await page.locator('.abs-tree-row').filter({ hasText: 'note' }).first().click();
    await page.locator('.abs-tree-row').filter({ hasText: '便笺-Markdown-备忘单.md' }).click();
    await expect(page.locator('.cm-editor')).toBeVisible();

    const frontmatter = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' });
    const title = frontmatter.locator('input.abs-input').first();
    const originalTitle = await title.inputValue();
    await title.fill('会被丢弃的标题');
    await expect(page.getByText('本机草稿已保存', { exact: false })).toBeVisible({ timeout: 10_000 });

    await page.reload();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByText('发现未保存的草稿')).toBeVisible({ timeout: 15_000 });
    await dialog.getByRole('button', { name: '丢弃草稿' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(title).toHaveValue(originalTitle);
    await expect(page.getByText('已丢弃本机草稿')).toBeVisible();

    await page.reload();
    await expect(page.locator('.cm-editor')).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    // 丢弃会同时删掉草稿箱里的对应草稿。
    await page.locator('.abs-brand').click();
    await page
      .getByRole('button', { name: /草稿箱/ })
      .first()
      .click();
    await expect(page.getByText('草稿箱是空的')).toBeVisible();
  });

  test('restores a new-post draft from a local autosave after a reload', async ({ page }) => {
    page.on('dialog', (dialog) => void dialog.accept());

    await page.goto('/?demo=1');
    await page.getByRole('button', { name: '新建文章' }).first().click();
    const newPostDialog = page.getByRole('dialog');
    await newPostDialog.locator('input.abs-input').first().fill('E2E 草稿新稿');
    await newPostDialog.getByRole('button', { name: '开始起草' }).click();
    await expect(page).toHaveURL(/new=1/);
    await expect(page.locator('.cm-editor')).toBeVisible();

    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\n新稿草稿正文');
    await expect(page.getByText('本机草稿已保存', { exact: false })).toBeVisible({ timeout: 10_000 });

    await page.reload();
    await expect(page).toHaveURL(/new=1/);
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByText('发现未保存的草稿')).toBeVisible({ timeout: 15_000 });
    await dialog.getByRole('button', { name: '恢复草稿' }).click();

    await expect(page.getByText('未提交').first()).toBeVisible();
    const frontmatter = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' });
    await expect(frontmatter.locator('input.abs-input').first()).toHaveValue('E2E 草稿新稿');
    await expect(page.locator('.cm-content')).toContainText('新稿草稿正文');
  });

  test('keeps error and confirmation toasts readable on both night and day paper', async ({ page }) => {
    await page.goto('/?demo=1');
    await page.locator('.abs-tree-row').filter({ hasText: 'note' }).first().click();
    await page.locator('.abs-tree-row').filter({ hasText: '便笺-Markdown-备忘单.md' }).click();
    await page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' }).locator('input.abs-input').first().fill('');
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme === 'dark' ? 'night' : 'day');
      await page.locator('.abs-stamp').click();
      await expect(page.getByRole('button', { name: '确认盖章' })).toHaveCount(0);
      await expect(page.locator('section.abs-paper [aria-invalid="true"]').first()).toBeFocused();
      await expect(page.getByText('有必填字段为空或格式不正确。')).toBeVisible();
      const error = await tokenContrast(page, 'error');
      expect(error.length).toBeGreaterThanOrEqual(2);
      await page.getByRole('button', { name: '关闭提示' }).click();
      await page.keyboard.press('Escape');
      await page.getByRole('main').getByRole('button', { name: '回到工作台', exact: true }).click();
      await expect(page.locator('[data-abs-confirm] p')).toBeVisible();
      const confirm = await tokenContrast(page, 'confirm');
      expect(confirm.length).toBeGreaterThanOrEqual(3);
      for (const token of [...error, ...confirm]) {
        expect(token.ratio, `${token.color} in ${colorScheme}`).toBeGreaterThanOrEqual(4.5);
      }
      await answerConfirm(page, '继续编辑');
    }
  });

  test('keeps markdown syntax readable in both night and day themes', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/?demo=1');
    await page.locator('.abs-tree-row').filter({ hasText: 'note' }).first().click();
    await page.locator('.abs-tree-row').filter({ hasText: '便笺-Markdown-备忘单.md' }).click();
    await expect(page.locator('.cm-editor')).toBeVisible();

    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    // insertText 绕过 closeBrackets 的自动补全，避免 []/()/`` 被成对插入。
    await page.keyboard.insertText(
      '\n\n## 颜色标题\n\n> 引用\n\n---\n\n- [x] 任务\n\n**粗体** *斜体* ~~删除~~\n\n`代码`\n\n[链接](https://example.com "标题")\n\n<!-- 注释 -->\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n',
    );
    await expect(page.locator('.cm-content')).toContainText('颜色标题');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');

    const night = await tokenContrast(page);
    expect(night.length).toBeGreaterThanOrEqual(5);
    for (const token of night) {
      expect(token.ratio, `${token.color} on night paper`).toBeGreaterThanOrEqual(4.5);
    }
    expect(night.map((token) => token.color)).not.toContain('rgb(34, 17, 153)');

    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'day');
    const day = await tokenContrast(page);
    expect(day.length).toBeGreaterThanOrEqual(5);
    for (const token of day) {
      expect(token.ratio, `${token.color} on day paper`).toBeGreaterThanOrEqual(4.5);
    }
    expect(day.map((token) => token.color)).not.toEqual(night.map((token) => token.color));
  });

  test('exports demo configuration as a JSON download without PATs or a password prompt', async ({ page }) => {
    await page.goto('/?demo=1#/settings');
    const transfer = page.locator('section.abs-paper').filter({ hasText: '配置导入与导出' });
    await expect(transfer).toContainText('演示模式不支持导入');
    await expect(transfer.getByRole('button', { name: '导入配置', exact: true })).toBeDisabled();

    await transfer.getByRole('button', { name: '导出配置', exact: true }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('演示模式没有 PAT；导出文件只包含演示配置。')).toBeVisible();
    await expect(dialog.locator('input[type="password"]')).toHaveCount(0);

    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '继续导出' }).click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toMatch(/^astro-blog-studio-config-\d{8}-\d{6}\.json$/);
    const document = await readDownloadedJson<{
      format: string;
      version: number;
      source: string;
      tokens: Record<string, string>;
      settings: {
        content: { rootDir: string };
        commit: { create: string };
        frontmatter: { fields: unknown[] };
        editor: Record<string, unknown>;
        appearance: Record<string, unknown>;
        security: Record<string, unknown>;
      };
    }>(download);

    expect(document.format).toBe('astro-blog-studio/config-export');
    expect(document.version).toBe(1);
    expect(document.source).toBe('demo');
    expect(document.tokens).toEqual({});
    expect(document.settings.content.rootDir).toBe('src');
    expect(document.settings.commit.create).toBeTruthy();
    expect(Array.isArray(document.settings.frontmatter.fields)).toBe(true);
    expect(Object.keys(document.settings.editor).length).toBeGreaterThan(0);
    expect(Object.keys(document.settings.appearance).length).toBeGreaterThan(0);
    expect(Object.keys(document.settings.security).length).toBeGreaterThan(0);
    await expect(dialog).toBeHidden();
    await expect(page.getByText('配置已导出', { exact: true })).toBeVisible();
  });
});

test('quick edit creates a missing file only after stamp confirmation', async ({ page }) => {
  await page.goto('/?demo=1#/edit?path=abc.md');
  await page.getByRole('button', { name: '在此路径新建 · abc.md' }).click();
  await expect(page).toHaveURL(/new=1/);
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+s');
  await expect(page).toHaveURL(/new=1/);
  await expect(page.getByRole('button', { name: '确认创建' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: '保存并提交' })).toBeVisible();
  await page.keyboard.press('Control+s');
  await expect(page.getByRole('button', { name: '确认盖章' })).toBeVisible();
});
