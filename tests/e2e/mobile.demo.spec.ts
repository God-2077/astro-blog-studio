import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });

test('starts at the top and keeps jumps, invalid fields and the corrected save in view', async ({ page }) => {
  await page.goto('/');
  const demo = page.getByRole('link', { name: '先看演示' });
  await expect(demo).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await demo.click();
  const note = page.getByText('便笺：Markdown 备忘单', { exact: true }).first();
  await expect(note).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await note.click();
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('ABC');
  const barBottom = await page.locator('.abs-topbar').evaluate((bar) => bar.getBoundingClientRect().bottom);
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.getRangeAt(0).getBoundingClientRect().top))
    .toBeGreaterThan(barBottom);
  const stamp = page.locator('.abs-stamp');
  await stamp.click();
  const message = page.getByLabel('提交消息', { exact: true });
  await message.fill('test: preserve this message');
  await page.keyboard.press('Escape');
  const title = page.locator('section.abs-paper').filter({ hasText: 'FRONTMATTER' }).locator('input.abs-input').first();
  await title.fill('');
  await stamp.click();
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport();
  await expect(message).toBeHidden();
  await title.fill('修订备忘单');
  await page.keyboard.press('Control+s');
  await expect(message).toHaveValue('test: preserve this message');
  const confirm = page.getByRole('button', { name: '确认盖章' });
  await expect(confirm).toBeInViewport();
  await confirm.click();
  await expect(page.getByText('已提交 · 1 个提交')).toBeVisible();
});

test('wraps complete commit messages in both new post dialogs', async ({ page }) => {
  await page.goto('/?demo=1');
  for (const daybook of [false, true]) {
    if (daybook) await page.getByRole('button', { name: '切换到 Daybook' }).click();
    await page
      .getByRole('button', { name: daybook ? '新建' : '新建文章', exact: true })
      .first()
      .click();
    const dialog = page.getByRole('dialog');
    if (daybook) await dialog.getByText('文章', { exact: true }).click();
    await dialog.locator('input.abs-input').first().fill('MobileWritingExperience'.repeat(4));
    const message = dialog.locator('code.text-sakura');
    await expect.poll(() => message.evaluate((e) => e.textContent?.length)).toBeGreaterThan(90);
    expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
  }
});

test('keeps drawer navigation inside the panel and restores focus and scroll', async ({ page }) => {
  await page.goto('/?demo=1');
  await page.locator('.abs-topbar').getByRole('link', { name: '设置' }).click();
  const trigger = page.getByRole('button', { name: '打开文件索引' });
  await page.evaluate(() => window.scrollTo(0, 120));
  const start = await page.evaluate(() => window.scrollY);
  await trigger.click();
  const dialog = page.getByRole('dialog');
  const close = dialog.getByRole('button', { name: '关闭文件索引' });
  await expect(close).toBeFocused();
  for (const key of ['Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab']) {
    await page.keyboard.press(key);
    expect(await dialog.evaluate((e) => e.contains(document.activeElement))).toBe(true);
  }
  await page.mouse.move(120, 450);
  await page.mouse.wheel(0, 800);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(start);
  await trigger.click();
  await page.touchscreen.tap(315, 350);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await close.click();
  await expect(trigger).toBeFocused();
});
