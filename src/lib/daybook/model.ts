import type { FrontmatterField } from '@/lib/frontmatter/fields';
import { serializeFieldLines } from '@/lib/markdown/document';
import { resolveManualFilename } from '@/lib/paths/filename';
import { basename, dirname, isMarkdownFile, joinPath, normalizeRepoPath } from '@/lib/paths/paths';
import { padNumber } from '@/lib/utils/date';

export const DAYBOOK_KINDS = ['daily', 'post', 'page'] as const;

export type DaybookKind = (typeof DAYBOOK_KINDS)[number];

/** The three content directories of an astro-daybook repository. */
export const DAYBOOK_DIRS: Record<DaybookKind, string> = {
  daily: 'daily',
  post: 'post',
  page: 'pages',
};

/** Non-content files that stay visible in the index card for quick editing. */
export const DAYBOOK_AUX_PATHS = ['config/site.ts', 'config/links.ts', 'spec/about.mdx'] as const;

/** Valid `hideFrom` targets, mirroring HIDE_FROM in astro-daybook/src/lib/content/schema.ts. */
export const DAYBOOK_HIDE_FROM_OPTIONS = ['home', 'rss', 'archive', 'search', 'tag', 'category', 'sitemap'] as const;

/**
 * Field sets mirror astro-daybook/src/lib/content/schema.ts: daily and post
 * extend the shared base fields, while page has its own smaller shape (no
 * slug/permalink/pin). Order is tuned for the form: title first, booleans last.
 */
export const DAYBOOK_FIELDS: Record<DaybookKind, FrontmatterField[]> = {
  daily: [
    { name: 'title', type: 'string', required: false },
    { name: 'date', type: 'datetime', required: true },
    { name: 'updated', type: 'datetime', required: false },
    { name: 'description', type: 'string', required: false },
    { name: 'category', type: 'string', required: false },
    { name: 'slug', type: 'string', required: false },
    { name: 'permalink', type: 'string', required: false },
    { name: 'password', type: 'string', required: false },
    { name: 'hideFrom', type: 'enum-list', required: false, options: [...DAYBOOK_HIDE_FROM_OPTIONS] },
    { name: 'draft', type: 'boolean', required: false },
    { name: 'pin', type: 'boolean', required: false },
    { name: 'hideHomeTitle', type: 'boolean', required: false },
    { name: 'comments', type: 'boolean', required: false },
  ],
  post: [
    { name: 'title', type: 'string', required: true },
    { name: 'date', type: 'datetime', required: true },
    { name: 'updated', type: 'datetime', required: false },
    { name: 'description', type: 'string', required: false },
    { name: 'slug', type: 'string', required: false },
    { name: 'permalink', type: 'string', required: false },
    { name: 'password', type: 'string', required: false },
    { name: 'categories', type: 'list', required: false },
    { name: 'tags', type: 'list', required: false },
    { name: 'keywords', type: 'list', required: false },
    { name: 'hideFrom', type: 'enum-list', required: false, options: [...DAYBOOK_HIDE_FROM_OPTIONS] },
    { name: 'draft', type: 'boolean', required: false },
    { name: 'pin', type: 'boolean', required: false },
    { name: 'comments', type: 'boolean', required: false },
  ],
  page: [
    { name: 'title', type: 'string', required: true },
    { name: 'date', type: 'datetime', required: false },
    { name: 'updated', type: 'datetime', required: false },
    { name: 'description', type: 'string', required: false },
    { name: 'hideFrom', type: 'enum-list', required: false, options: [...DAYBOOK_HIDE_FROM_OPTIONS] },
    { name: 'draft', type: 'boolean', required: false },
    { name: 'comments', type: 'boolean', required: false },
  ],
};

const EMPTY_FIELDS: FrontmatterField[] = [];

/** Type of a content file, or null for auxiliary/unknown paths. */
export function daybookKindForPath(path: string): DaybookKind | null {
  const normalized = normalizeRepoPath(path);
  for (const kind of DAYBOOK_KINDS) {
    if (normalized.startsWith(`${DAYBOOK_DIRS[kind]}/`)) return kind;
  }
  return null;
}

/** The editor form fields for a path; auxiliary files such as spec/about.mdx have none. */
export function daybookFieldsForPath(path: string): FrontmatterField[] {
  const kind = daybookKindForPath(path);
  return kind ? DAYBOOK_FIELDS[kind] : EMPTY_FIELDS;
}

/** Markdown files under daily/post/pages are content; config and spec files are not. */
export function isDaybookContentPath(path: string, extensions: readonly string[]): boolean {
  return daybookKindForPath(path) !== null && isMarkdownFile(path, extensions);
}

/** Exact auxiliary files plus the three content directories. */
export function isDaybookAllowlistedPath(path: string, extensions: readonly string[]): boolean {
  const normalized = normalizeRepoPath(path);
  if ((DAYBOOK_AUX_PATHS as readonly string[]).includes(normalized)) return true;
  return isDaybookContentPath(normalized, extensions);
}

export function daybookDirectory(kind: DaybookKind, input: string): string | null {
  const subdir = input.trim();
  if (!subdir) return DAYBOOK_DIRS[kind];
  const parts = subdir.replaceAll('\\', '/').split('/');
  if (parts.some((part) => part !== part.trim() || resolveManualFilename(part).issue)) return null;
  return joinPath(DAYBOOK_DIRS[kind], subdir);
}

const DAILY_FILE_RE = /^(\d{2}-\d{2})-(\d{2,})\.(?:md|mdx)$/i;

// 仅统计目标目录直属的当日日记，旧格式不参与编号。
export function nextDailyFilename(paths: Iterable<string>, day: string, directory: string): string {
  const date = day.slice(5);
  let max = 0;
  for (const path of paths) {
    const normalized = normalizeRepoPath(path);
    if (dirname(normalized) !== directory) continue;
    const match = DAILY_FILE_RE.exec(basename(normalized));
    if (!match || match[1] !== date) continue;
    const value = Number(match[2]);
    if (Number.isFinite(value) && value > max) max = value;
  }
  return `${date}-${padNumber(max + 1)}`;
}

export interface DaybookDocumentInput {
  title: string;
  date: string;
}

/** Initial frontmatter for a new daybook file, including every schema default. */
export function buildDaybookDocument(kind: DaybookKind, input: DaybookDocumentInput): string {
  const lines: string[] = [];
  const title = input.title.trim();
  const add = (key: string, value: unknown): void => {
    lines.push(...serializeFieldLines(key, value));
  };

  if (kind === 'daily') {
    if (title) add('title', title);
    add('date', input.date);
    add('draft', false);
    add('pin', false);
    add('hideHomeTitle', false);
    add('comments', true);
  } else if (kind === 'post') {
    if (title) add('title', title);
    add('date', input.date);
    add('categories', []);
    add('tags', []);
    add('keywords', []);
    add('draft', false);
    add('pin', false);
    add('comments', true);
  } else {
    if (title) add('title', title);
    add('date', input.date);
    add('hideFrom', []);
    add('draft', false);
    add('comments', true);
  }

  return `---\n${lines.join('\n')}\n---\n\n`;
}
