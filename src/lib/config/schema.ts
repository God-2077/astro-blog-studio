import { z } from 'zod';
import {
  DEFAULT_FRONTMATTER_FIELDS,
  FRONTMATTER_FIELD_TYPES,
  MAX_ENUM_OPTION_LENGTH,
  MAX_ENUM_OPTIONS,
} from '@/lib/frontmatter/fields';
import { LOCALES } from '@/lib/i18n/locale';

export const repoSchema = z.object({
  owner: z.string().min(1),
  name: z.string().min(1),
  branch: z.string().min(1),
});

/** Home-page frontmatter index: how many 20-file batches may be in flight. */
export const INDEX_CONCURRENCY_MIN = 1;
export const INDEX_CONCURRENCY_MAX = 10;
export const INDEX_CONCURRENCY_DEFAULT = 3;

export function clampIndexConcurrency(value: number): number {
  if (!Number.isFinite(value)) return INDEX_CONCURRENCY_DEFAULT;
  return Math.min(INDEX_CONCURRENCY_MAX, Math.max(INDEX_CONCURRENCY_MIN, Math.trunc(value)));
}

export const frontmatterFieldSchema = z.object({
  name: z.string().min(1).max(64),
  type: z.enum(FRONTMATTER_FIELD_TYPES),
  required: z.boolean(),
  // 旧配置没有这些键；undefined 表示沿用默认布局/默认值回退规则。
  fullWidth: z.boolean().optional().catch(undefined),
  defaultValue: z.string().max(4000).optional().catch(undefined),
  description: z.string().max(500).optional().catch(undefined),
  options: z.array(z.string().max(MAX_ENUM_OPTION_LENGTH)).max(MAX_ENUM_OPTIONS).optional(),
});

export const frontmatterSettingsSchema = z
  .object({
    fields: z.array(frontmatterFieldSchema),
  })
  .default({ fields: DEFAULT_FRONTMATTER_FIELDS });

export function validTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export const contentSettingsSchema = z.object({
  rootDir: z.string(),
  // astro-daybook repositories use a fixed daily/post/pages layout at the repo
  // root. The flag lives in content settings so it follows repo profiles,
  // config import/export and repository switching automatically.
  daybook: z.boolean().default(false).catch(false),
  extensions: z.array(z.string()),
  excludes: z.array(z.string()),
  timezone: z.string().trim().refine(validTimeZone).catch('Asia/Shanghai'),
  // `.catch` keeps settings saved by older versions (and junk values) usable
  // instead of resetting the whole persisted object in the store merge.
  indexConcurrency: z.number().int().min(INDEX_CONCURRENCY_MIN).max(INDEX_CONCURRENCY_MAX).catch(INDEX_CONCURRENCY_DEFAULT),
});

export const commitSettingsSchema = z.object({
  create: z.string(),
  update: z.string(),
  delete: z.string(),
  move: z.string(),
  confirmBeforeCommit: z.boolean(),
});

export const repoProfileSchema = z.object({
  owner: z.string().min(1),
  name: z.string().min(1),
  branch: z.string().min(1),
  content: contentSettingsSchema,
  commit: commitSettingsSchema,
  frontmatter: frontmatterSettingsSchema,
});

export const settingsSchema = z.object({
  version: z.literal(1),
  repo: repoSchema.nullable(),
  // Inactive repositories only. The active repository is materialized into the
  // top-level repo/content/commit/frontmatter fields so existing consumers keep
  // reading one active configuration.
  repos: z.array(repoProfileSchema).catch([]).default([]),
  content: contentSettingsSchema,
  commit: commitSettingsSchema,
  editor: z.object({
    defaultDir: z.string(),
    filenameTemplate: z.string(),
    updateUpdatedAt: z.boolean(),
    layout: z.enum(['split', 'tabs']).catch('split'),
    showLineNumbers: z.boolean(),
    fontSize: z.number().min(12).max(20),
    externalImages: z.boolean(),
    backupUnsaved: z.boolean().default(true),
  }),
  frontmatter: frontmatterSettingsSchema,
  appearance: z.object({
    // native 是早期版本的无界面占位值，读取时迁移到 system。
    theme: z
      .enum(['native', 'system', 'day', 'night'])
      .transform((value) => (value === 'native' ? 'system' : value))
      .catch('system'),
    // 未设置时跟随浏览器语言；显式选择后持久化。
    locale: z.enum(LOCALES).optional().catch(undefined),
    motion: z.enum(['full', 'reduced', 'off']),
    density: z.enum(['cozy', 'compact']),
  }),
  security: z.object({
    autoLockMinutes: z.number().min(0).max(240),
  }),
  advanced: z.object({
    debug: z.boolean(),
  }),
});

export type Settings = z.infer<typeof settingsSchema>;
export type RepoConfig = z.infer<typeof repoSchema>;
export type RepoProfile = z.infer<typeof repoProfileSchema>;
export type ContentSettings = z.infer<typeof contentSettingsSchema>;
export type CommitSettings = z.infer<typeof commitSettingsSchema>;
export type FrontmatterSettings = z.infer<typeof frontmatterSettingsSchema>;
