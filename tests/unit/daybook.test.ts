import { describe, expect, it } from 'vitest';
import { restoreToEditorState } from '@/lib/backup/model';
import { defaultSettings } from '@/lib/config/defaults';
import { settingsSchema } from '@/lib/config/schema';
import { contentSignature } from '@/lib/content/model';
import {
  buildDaybookDocument,
  DAYBOOK_AUX_PATHS,
  DAYBOOK_FIELDS,
  DAYBOOK_HIDE_FROM_OPTIONS,
  daybookDirectory,
  daybookFieldsForPath,
  daybookKindForPath,
  isDaybookAllowlistedPath,
  isDaybookContentPath,
  nextDailyFilename,
} from '@/lib/daybook/model';
import { draftFromText, draftToBackup } from '@/lib/drafts/model';
import { buildFrontmatterPatch, buildNewPostDocument, formValuesFromData } from '@/lib/frontmatter/fields';
import { parseDocument } from '@/lib/markdown/document';
import { buildTreeModel } from '@/lib/tree/model';
import { formatInTimeZone } from '@/lib/utils/date';

function frontmatterKeys(document: string): string[] {
  return document
    .split('\n')
    .map((line) => /^([A-Za-z0-9_$]+):/.exec(line)?.[1])
    .filter((key): key is string => Boolean(key));
}

describe('daybook paths and fields', () => {
  it('maps the three content directories to their schema field sets', () => {
    expect(daybookKindForPath('daily/2026-06-01-01.md')).toBe('daily');
    expect(daybookKindForPath('post/hello.md')).toBe('post');
    expect(daybookKindForPath('pages/guestbook.md')).toBe('page');
    expect(daybookKindForPath('config/site.ts')).toBeNull();
    expect(daybookKindForPath('spec/about.mdx')).toBeNull();

    expect(daybookFieldsForPath('daily/x.md')).toBe(DAYBOOK_FIELDS.daily);
    expect(daybookFieldsForPath('post/x.md')).toBe(DAYBOOK_FIELDS.post);
    expect(daybookFieldsForPath('pages/x.md')).toBe(DAYBOOK_FIELDS.page);
    expect(daybookFieldsForPath('spec/about.mdx')).toEqual([]);
    for (const kind of ['daily', 'post', 'page'] as const) {
      const fields = DAYBOOK_FIELDS[kind];
      expect(fields[0]?.name).toBe('title');
      const firstBoolean = fields.findIndex((field) => field.type === 'boolean');
      expect(firstBoolean).toBeGreaterThan(0);
      expect(fields.slice(firstBoolean).every((field) => field.type === 'boolean')).toBe(true);
      expect(fields.find((field) => field.name === 'hideFrom')).toMatchObject({
        type: 'enum-list',
        options: [...DAYBOOK_HIDE_FROM_OPTIONS],
      });
      expect(fields.find((field) => field.name === 'date')?.type).toBe('datetime');
      expect(fields.find((field) => field.name === 'updated')?.type).toBe('datetime');
    }
  });

  it.each(['daily/notes.md', 'post/notes.md'])('supports optional Cap verification in %s without changing password', (path) => {
    const fields = daybookFieldsForPath(path);
    expect(fields.find((field) => field.name === 'cap')).toMatchObject({ type: 'boolean', required: false });
    const input = { title: '笔记', date: '2026-06-01' };
    expect(parseDocument(buildNewPostDocument(fields, input)).data.cap).toBe(false);

    const original = { ...input, password: 'paper' };
    const form = formValuesFromData(fields, original);
    expect(form.cap).toBe(false);
    expect(buildFrontmatterPatch(fields, form, original).patch).toEqual({});
    expect(buildFrontmatterPatch(fields, { ...form, cap: true }, original).patch).toEqual({ cap: true });

    const enabled = { ...original, cap: true };
    expect(formValuesFromData(fields, enabled).cap).toBe(true);
    expect(buildFrontmatterPatch(fields, form, enabled).patch).toEqual({ cap: false });
  });

  it('restores cap from older drafts without overriding an explicit checkbox edit', () => {
    const path = 'post/notes.mdx';
    const fields = daybookFieldsForPath(path);
    const text = "---\ntitle: 笔记\ndate: '2026-06-01'\ncap: true\n---\n正文\n";
    const draft = draftFromText({
      repoKey: 'demo:owner/daybook@main',
      path,
      text,
      fields: fields.filter((field) => field.name !== 'cap'),
      baseSha: 'original',
    });
    const restored = restoreToEditorState(draftToBackup(draft), text, { fields });
    expect(restored.form.cap).toBe(true);
    expect(buildFrontmatterPatch(fields, restored.form, restored.originalData).patch).toEqual({});

    draft.state.form.cap = false;
    expect(restoreToEditorState(draftToBackup(draft), text, { fields }).form.cap).toBe(false);
  });

  it('keeps only the daybook allowlist and its content markdown visible', () => {
    const extensions = ['.md', '.mdx'];
    expect(isDaybookAllowlistedPath('daily/2026-01-01-01.md', extensions)).toBe(true);
    expect(isDaybookAllowlistedPath('config/site.ts', extensions)).toBe(true);
    expect(isDaybookAllowlistedPath('config/config.ts', extensions)).toBe(false);
    expect(isDaybookAllowlistedPath('spec/about.mdx', extensions)).toBe(true);
    expect(isDaybookAllowlistedPath('README.md', extensions)).toBe(false);
    expect(isDaybookAllowlistedPath('public/avatar.svg', extensions)).toBe(false);
    expect(isDaybookContentPath('pages/about.md', extensions)).toBe(true);
    expect(isDaybookContentPath('config/site.ts', extensions)).toBe(false);
    expect(isDaybookContentPath('spec/about.mdx', extensions)).toBe(false);
    for (const aux of DAYBOOK_AUX_PATHS) {
      expect(isDaybookAllowlistedPath(aux, extensions)).toBe(true);
    }
  });

  it('numbers daily files within the selected directory only', () => {
    const paths = [
      'daily/2026-06-01-88.md',
      'daily/2026/06-01-03.mdx',
      'daily/2026/06-01-9.md',
      'daily/2026/06-01-hello.md',
      'daily/2026/archive/06-01-99.md',
      'daily/2026/05-31-09.md',
    ];
    expect(nextDailyFilename(paths, '2026-06-01', 'daily/2026')).toBe('06-01-04');
    expect(nextDailyFilename(paths, '2026-06-01', 'daily/2026/archive')).toBe('06-01-100');
    expect(nextDailyFilename(paths, '2026-06-01', 'daily')).toBe('06-01-01');
    expect(nextDailyFilename(paths, '2026-06-02', 'daily/2026')).toBe('06-02-01');
  });

  it('keeps relative subdirectories under the selected type', () => {
    expect(daybookDirectory('post', '')).toBe('post');
    expect(daybookDirectory('daily', '2026/旅行')).toBe('daily/2026/旅行');
    for (const path of ['../post', '/root', 'a//b', 'a/./b', 'a/..', 'a\\..\\b', 'C:/tmp', 'a?'])
      expect(daybookDirectory('daily', path)).toBeNull();
  });

  it('builds the initial frontmatter with the daybook schema defaults', () => {
    const daily = buildDaybookDocument('daily', { title: '今天的记录', date: '2026-06-01' });
    expect(daily).toContain("date: '2026-06-01'");
    expect(daily).toContain('title: 今天的记录');
    expect(daily).toContain('draft: false');
    expect(daily).toContain('pin: false');
    expect(parseDocument(daily).data.cap).toBe(false);
    expect(daily).toContain('comments: true');
    expect(daily).toContain('hideHomeTitle: false');
    expect(daily.endsWith('---\n\n')).toBe(true);
    expect(frontmatterKeys(daily)).toEqual(['title', 'date', 'draft', 'pin', 'cap', 'hideHomeTitle', 'comments']);

    const untitled = buildDaybookDocument('daily', { title: '', date: '2026-06-01' });
    expect(frontmatterKeys(untitled)).toEqual(['date', 'draft', 'pin', 'cap', 'hideHomeTitle', 'comments']);

    const timed = buildDaybookDocument('daily', { title: '带时间', date: '2026-06-01 12:34:56' });
    expect(timed).toContain("date: '2026-06-01 12:34:56'");

    const post = buildDaybookDocument('post', { title: '文章', date: '2026-06-01' });
    expect(post).toContain('categories: []');
    expect(post).toContain('tags: []');
    expect(post).toContain('keywords: []');
    expect(post).toContain('draft: false');
    expect(post).toContain('pin: false');
    expect(parseDocument(post).data.cap).toBe(false);
    expect(post).toContain('comments: true');
    expect(frontmatterKeys(post)).toEqual([
      'title',
      'date',
      'categories',
      'tags',
      'keywords',
      'draft',
      'pin',
      'cap',
      'comments',
    ]);

    const page = buildDaybookDocument('page', { title: '关于', date: '2026-06-01' });
    expect(daybookFieldsForPath('pages/guestbook.mdx').some((field) => field.name === 'cap')).toBe(false);
    expect(page).toContain('title: 关于');
    expect(page).toContain("date: '2026-06-01'");
    expect(page).toContain('draft: false');
    expect(page).toContain('hideFrom: []');
    expect(page).toContain('comments: true');
    expect(frontmatterKeys(page)).toEqual(['title', 'date', 'hideFrom', 'draft', 'comments']);
    expect(page).not.toContain('pin:');
    expect(page).not.toContain('slug:');
  });

  it('uses the repository timezone date for the default daybook file name', () => {
    const instant = new Date('2026-06-01T16:30:00Z');
    expect(formatInTimeZone(instant, 'Asia/Shanghai').slice(0, 10)).toBe('2026-06-02');
  });
});

describe('daybook tree and cache identity', () => {
  it('shows exactly the daybook content and auxiliary files at the repo root', () => {
    const entries = [
      { path: 'daily/2026-06-01-01.md', sha: 'a' },
      { path: 'post/hello.md', sha: 'b' },
      { path: 'pages/guestbook.md', sha: 'c' },
      { path: 'pages/secret.md', sha: 'd' },
      { path: 'config/site.ts', sha: 'e' },
      { path: 'config/links.ts', sha: 'f' },
      { path: 'spec/about.mdx', sha: 'g' },
      { path: 'README.md', sha: 'h' },
      { path: 'public/avatar.svg', sha: 'i' },
      { path: 'post/notes.txt', sha: 'j' },
    ];
    const model = buildTreeModel(entries, {
      rootDir: '',
      extensions: ['.md', '.mdx'],
      excludes: ['pages/secret.md'],
      daybook: true,
    });
    expect(model.files.map((file) => file.path)).toEqual([
      'config/links.ts',
      'config/site.ts',
      'daily/2026-06-01-01.md',
      'pages/guestbook.md',
      'post/hello.md',
      'spec/about.mdx',
    ]);
    expect(model.totalMarkdown).toBe(3);
    expect(model.excludedCount).toBe(1);
    expect(model.nodes.map((node) => node.name)).toEqual(['config', 'daily', 'pages', 'post', 'spec']);
  });

  it('adds a daybook marker only for daybook cache signatures', () => {
    const base = { rootDir: '', extensions: ['.md'], excludes: [] };
    const blog = contentSignature({ ...base, daybook: false });
    const daybook = contentSignature({ ...base, daybook: true });
    expect(blog).not.toContain('daybook');
    expect(daybook).toBe(`${blog}\u0000daybook`);
  });
});

describe('daybook settings defaults', () => {
  it('defaults the flag to false for settings saved before daybook support', () => {
    const legacyContent = { ...defaultSettings.content } as Record<string, unknown>;
    delete legacyContent.daybook;
    const parsed = settingsSchema.safeParse({ ...defaultSettings, content: legacyContent });
    expect(parsed.success).toBe(true);
    expect(parsed.success ? parsed.data.content.daybook : null).toBe(false);
  });

  it('keeps an explicitly enabled daybook flag', () => {
    const parsed = settingsSchema.safeParse({
      ...defaultSettings,
      content: { ...defaultSettings.content, daybook: true },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success ? parsed.data.content.daybook : null).toBe(true);
  });
});
