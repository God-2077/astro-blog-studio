import { describe, expect, it } from 'vitest';
import { defaultSettings } from '@/lib/config/defaults';
import { settingsSchema } from '@/lib/config/schema';
import {
  buildFrontmatterPatch,
  buildNewPostDocument,
  cloneFrontmatterFields,
  DEFAULT_FRONTMATTER_FIELDS,
  defaultValueForField,
  type FrontmatterField,
  formValuesFromData,
  hasRequiredTitleField,
  isFullWidthField,
  knownFieldHint,
  missingRequiredFieldNames,
  moveFrontmatterField,
  validateFrontmatterFields,
  valueToDisplay,
} from '@/lib/frontmatter/fields';

describe('frontmatter field definitions', () => {
  it('ships the common hello-world fields with title/date required', () => {
    const names = DEFAULT_FRONTMATTER_FIELDS.map((field) => field.name);
    expect(names).toEqual(['title', 'date', 'updated', 'description', 'categories', 'tags', 'draft']);
    expect(DEFAULT_FRONTMATTER_FIELDS.filter((field) => field.required).map((field) => field.name)).toEqual(['title', 'date']);
    expect(DEFAULT_FRONTMATTER_FIELDS.find((field) => field.name === 'date')?.type).toBe('datetime');
    expect(DEFAULT_FRONTMATTER_FIELDS.find((field) => field.name === 'updated')?.type).toBe('datetime');
    expect(cloneFrontmatterFields(DEFAULT_FRONTMATTER_FIELDS)).not.toBe(DEFAULT_FRONTMATTER_FIELDS);
  });

  it('only shows generic hints for the matching field type', () => {
    expect(knownFieldHint('hideFrom', 'string')).toBe('home / home_rss / rss / all');
    expect(knownFieldHint('hideFrom', 'enum-list')).toBeUndefined();
    expect(knownFieldHint('categories', 'list')).toBeTruthy();
  });

  it('validates names, duplicates and reserved names', () => {
    expect(
      validateFrontmatterFields([
        { name: 'title', type: 'string', required: true },
        { name: '', type: 'string', required: false },
        { name: 'bad name', type: 'string', required: false },
        { name: '__proto__', type: 'string', required: false },
        { name: 'title', type: 'string', required: false },
      ]).map((issue) => issue.message),
    ).toEqual(
      expect.arrayContaining([
        '字段名不能为空',
        '字段名只能包含字母、数字、下划线或连字符，且以字母/下划线开头',
        '字段名 __proto__ 是保留名',
        '字段名 title 重复',
      ]),
    );
    expect(validateFrontmatterFields([{ name: 'custom_field', type: 'boolean', required: false }])).toEqual([]);
  });

  it('migrates persisted settings without frontmatter fields', () => {
    const legacyWithTemplate = {
      ...defaultSettings,
      frontmatter: undefined,
      editor: { ...defaultSettings.editor, frontmatterTemplate: '---\ntitle: x\n---' },
    };
    const parsed = settingsSchema.safeParse(legacyWithTemplate);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.frontmatter.fields).toEqual(DEFAULT_FRONTMATTER_FIELDS);
    expect('frontmatterTemplate' in parsed.data.editor).toBe(false);
  });
});

describe('frontmatter form mapping', () => {
  it('maps nested categories and lists into editable strings', () => {
    const values = formValuesFromData(DEFAULT_FRONTMATTER_FIELDS, {
      title: '标题',
      categories: [['笔记', '备忘'], ['文章']],
      tags: ['a', 'b'],
      draft: true,
      sticky: false,
    });
    expect(values.title).toBe('标题');
    expect(values.categories).toBe('笔记 > 备忘, 文章');
    expect(values.tags).toBe('a, b');
    expect(values.draft).toBe(true);
    expect(valueToDisplay({ name: 'categories', type: 'list', required: false }, [['a', 'b']])).toBe('a > b');
  });

  it('builds a minimal patch and removes cleared optional fields', () => {
    const fields: FrontmatterField[] = [
      { name: 'title', type: 'string', required: true },
      { name: 'description', type: 'string', required: false },
      { name: 'draft', type: 'boolean', required: false },
      { name: 'tags', type: 'list', required: false },
      { name: 'date', type: 'date', required: false },
    ];
    const result = buildFrontmatterPatch(
      fields,
      { title: 'New', description: '', draft: false, tags: '', date: '' },
      { title: 'Old', draft: true, tags: ['a'] },
    );
    expect(result.errors).toEqual({});
    expect(result.patch).toEqual({ title: 'New', draft: false, tags: null });
  });

  it('blocks empty required fields but accepts required false booleans', () => {
    const requiredTitle = buildFrontmatterPatch([{ name: 'title', type: 'string', required: true }], { title: '   ' }, {});
    expect(requiredTitle.errors.title).toBeTruthy();
    expect(requiredTitle.patch).toEqual({});

    const requiredBoolean = buildFrontmatterPatch([{ name: 'draft', type: 'boolean', required: true }], { draft: false }, {});
    expect(requiredBoolean.errors).toEqual({});
    expect(requiredBoolean.patch).toEqual({ draft: false });
  });

  it('treats invalid fields as empty when switching to source mode', () => {
    const fields: FrontmatterField[] = [
      { name: 'title', type: 'string', required: true },
      { name: 'date', type: 'date', required: true },
      { name: 'description', type: 'string', required: false },
    ];
    const result = buildFrontmatterPatch(
      fields,
      { title: '   ', date: '2024/01/01', description: '仍然保留' },
      { title: '旧标题', date: '2024-01-01 00:00:00', description: '旧描述' },
      { invalidAsEmpty: true },
    );
    expect(result.errors).toEqual({});
    expect(result.patch).toEqual({ title: null, date: null, description: '仍然保留' });
  });

  it('does not add invalid optional fields that were not in the original file', () => {
    const result = buildFrontmatterPatch(
      [{ name: 'date', type: 'date', required: false }],
      { date: 'not a date' },
      {},
      { invalidAsEmpty: true },
    );
    expect(result.errors).toEqual({});
    expect(result.patch).toEqual({});
  });

  it('validates numbers and dates', () => {
    const numberError = buildFrontmatterPatch([{ name: 'order', type: 'number', required: false }], { order: 'NaN-ish' }, {});
    expect(numberError.errors.order).toBeTruthy();

    const dateError = buildFrontmatterPatch([{ name: 'date', type: 'date', required: true }], { date: '2024/01/01' }, {});
    expect(dateError.errors.date).toBeTruthy();

    const numberOk = buildFrontmatterPatch([{ name: 'order', type: 'number', required: false }], { order: '42' }, {});
    expect(numberOk.patch).toEqual({ order: 42 });
  });

  it('parses nested categories and fills updated automatically', () => {
    const fields: FrontmatterField[] = [
      { name: 'categories', type: 'list', required: false },
      { name: 'updated', type: 'datetime', required: false },
    ];
    const result = buildFrontmatterPatch(
      fields,
      { categories: '笔记 > 备忘, 文章', updated: '' },
      {},
      { autoUpdatedAt: '2026-10-18 12:00:00' },
    );
    expect(result.patch).toEqual({
      categories: [['笔记', '备忘'], ['文章']],
      updated: '2026-10-18 12:00:00',
    });
  });

  it('validates date-only and datetime formats separately', () => {
    const dateField: FrontmatterField = { name: 'published', type: 'date', required: false };
    expect(buildFrontmatterPatch([dateField], { published: '2024-01-01' }, {}).errors).toEqual({});
    expect(buildFrontmatterPatch([dateField], { published: '2024-01-01 00:00:00' }, {}).errors.published).toBeTruthy();

    const datetimeField: FrontmatterField = { name: 'published', type: 'datetime', required: false };
    expect(buildFrontmatterPatch([datetimeField], { published: '2024-01-01 00:00:00' }, {}).errors).toEqual({});
    expect(buildFrontmatterPatch([datetimeField], { published: '2024-01-01' }, {}).errors.published).toBeTruthy();
  });

  it('allows unchanged legacy date values and validates them after edits', () => {
    const dateField: FrontmatterField = { name: 'published', type: 'date', required: false };
    expect(
      buildFrontmatterPatch([dateField], { published: '2024-01-01 00:00:00' }, { published: '2024-01-01 00:00:00' }).errors,
    ).toEqual({});
    expect(
      buildFrontmatterPatch([dateField], { published: '2024-02-02 00:00:00' }, { published: '2024-01-01 00:00:00' }).errors
        .published,
    ).toBeTruthy();

    const datetimeField: FrontmatterField = { name: 'published', type: 'datetime', required: false };
    expect(buildFrontmatterPatch([datetimeField], { published: '2024-01-01' }, { published: '2024-01-01' }).errors).toEqual({});
    expect(
      buildFrontmatterPatch([datetimeField], { published: '2024-02-02' }, { published: '2024-01-01' }).errors.published,
    ).toBeTruthy();
  });

  it('formats automatic updated by the configured field type', () => {
    const dateOnly = buildFrontmatterPatch(
      [{ name: 'updated', type: 'date', required: false }],
      { updated: '' },
      {},
      { autoUpdatedAt: '2026-10-18 12:00:00' },
    );
    expect(dateOnly.patch).toEqual({ updated: '2026-10-18' });

    const datetime = buildFrontmatterPatch(
      [{ name: 'updated', type: 'datetime', required: false }],
      { updated: '' },
      {},
      { autoUpdatedAt: '2026-10-18 12:00:00' },
    );
    expect(datetime.patch).toEqual({ updated: '2026-10-18 12:00:00' });
  });

  it('validates enum candidates, defaults, and list output', () => {
    expect(
      validateFrontmatterFields([{ name: 'status', type: 'enum', required: false }]).map((issue) => issue.message),
    ).toEqual(expect.arrayContaining(['enum 字段至少需要一个候选值']));
    expect(
      validateFrontmatterFields([
        { name: 'status', type: 'enum', required: false, options: ['draft', 'live'], defaultValue: 'archived' },
      ]).map((issue) => issue.message),
    ).toEqual(expect.arrayContaining(['默认值不是有效的 enum']));
    expect(
      validateFrontmatterFields([{ name: 'status', type: 'enum', required: false, options: ['draft', 'draft'] }]).map(
        (issue) => issue.message,
      ),
    ).toEqual(expect.arrayContaining(['候选值 draft 重复']));
    expect(
      validateFrontmatterFields([{ name: 'status', type: 'enum', required: false, options: ['a,b'] }]).map(
        (issue) => issue.message,
      ),
    ).toEqual(expect.arrayContaining(['候选值不能包含英文逗号']));

    const fields: FrontmatterField[] = [
      { name: 'status', type: 'enum', required: true, options: ['draft', 'live'] },
      { name: 'flags', type: 'enum-list', required: false, options: ['a', 'b'] },
    ];
    const result = buildFrontmatterPatch(fields, { status: 'draft', flags: 'a, b' }, {});
    expect(result.errors).toEqual({});
    expect(result.patch).toEqual({ status: 'draft', flags: ['a', 'b'] });

    const invalid = buildFrontmatterPatch([fields[0] as FrontmatterField], { status: 'archived' }, {});
    expect(invalid.errors.status).toBeTruthy();
  });

  it('allows unchanged enum values that are no longer candidates', () => {
    const field: FrontmatterField = { name: 'status', type: 'enum', required: false, options: ['draft', 'live'] };
    expect(buildFrontmatterPatch([field], { status: 'archived' }, { status: 'archived' }).errors).toEqual({});
    expect(buildFrontmatterPatch([field], { status: 'new' }, { status: 'archived' }).errors.status).toBeTruthy();
  });

  it('does not remove unchanged empty optional values', () => {
    const result = buildFrontmatterPatch(
      [
        { name: 'password', type: 'string', required: false },
        { name: 'tags', type: 'list', required: false },
      ],
      { password: '', tags: '' },
      { password: '', tags: [] },
    );
    expect(result.patch).toEqual({});
  });

  it('lists missing required fields for the source mode hint', () => {
    expect(missingRequiredFieldNames(DEFAULT_FRONTMATTER_FIELDS, { title: 'x' })).toEqual(['date']);
    expect(missingRequiredFieldNames(DEFAULT_FRONTMATTER_FIELDS, { title: 'x', date: '2024-01-01 00:00:00' })).toEqual([]);
    expect(missingRequiredFieldNames([{ name: 'draft', type: 'boolean', required: true }], {})).toEqual([]);
    expect(missingRequiredFieldNames([{ name: 'tags', type: 'list', required: true }], { tags: [] })).toEqual(['tags']);
    expect(missingRequiredFieldNames([{ name: 'order', type: 'number', required: true }], { order: 0 })).toEqual([]);
  });
});

describe('new post title field', () => {
  it('shows the title input for the default required string title', () => {
    expect(hasRequiredTitleField(DEFAULT_FRONTMATTER_FIELDS)).toBe(true);
  });

  it('hides the title input when title is not configured', () => {
    expect(hasRequiredTitleField([{ name: 'date', type: 'date', required: true }])).toBe(false);
  });

  it('hides the title input when title is optional', () => {
    expect(hasRequiredTitleField([{ name: 'title', type: 'string', required: false }])).toBe(false);
  });

  it('hides the title input when title is required but not a string', () => {
    expect(hasRequiredTitleField([{ name: 'title', type: 'list', required: true }])).toBe(false);
  });
});

describe('new post document', () => {
  it('creates title/date/draft frontmatter and leaves optional fields for the editor', () => {
    const text = buildNewPostDocument(DEFAULT_FRONTMATTER_FIELDS, {
      title: '新文章',
      date: '2026-10-18 12:00:00',
    });
    expect(text.startsWith('---\n')).toBe(true);
    expect(text).toContain('title: 新文章');
    expect(text).toContain("date: '2026-10-18 12:00:00'");
    expect(text).toContain('draft: true');
    expect(text).not.toContain('categories');
    expect(text.endsWith('---\n\n')).toBe(true);
  });

  it('returns an empty document when no matching fields are configured', () => {
    expect(buildNewPostDocument([{ name: 'order', type: 'number', required: false }], { title: 'x', date: 'y' })).toBe('');
  });

  it('writes a full timestamp when date is configured as datetime', () => {
    const text = buildNewPostDocument([{ name: 'date', type: 'datetime', required: true }], {
      title: '',
      date: '2026-10-18 12:00:00',
    });
    expect(text).toContain("date: '2026-10-18 12:00:00'");
  });

  it('writes configured defaults for new posts only', () => {
    const fields: FrontmatterField[] = [
      { name: 'title', type: 'string', required: true },
      { name: 'date', type: 'date', required: true },
      { name: 'summary', type: 'text', required: false, defaultValue: '第一行\n第二行' },
      { name: 'series', type: 'list', required: false, defaultValue: 'a, b' },
      { name: 'order', type: 'number', required: false, defaultValue: '42' },
      { name: 'draft', type: 'boolean', required: false, defaultValue: 'false' },
    ];
    const text = buildNewPostDocument(fields, { title: '新文章', date: '2026-01-02 03:04:05' });
    expect(text).toContain("date: '2026-01-02'");
    expect(text).toContain('summary: "第一行\\n第二行"');
    expect(text).toContain('series:\n- a\n- b');
    expect(text).toContain('order: 42');
    expect(text).toContain('draft: false');

    expect(formValuesFromData(fields, {})).not.toHaveProperty('summary', '第一行\n第二行');
    expect(defaultValueForField(fields[3] as FrontmatterField)).toEqual(['a', 'b']);
  });

  it('keeps the legacy draft default until it is explicitly cleared', () => {
    const legacy: FrontmatterField = { name: 'draft', type: 'boolean', required: false };
    expect(defaultValueForField(legacy)).toBe(true);
    expect(defaultValueForField({ ...legacy, defaultValue: '' })).toBeUndefined();
    expect(defaultValueForField({ ...legacy, defaultValue: 'false' })).toBe(false);
  });
});

describe('frontmatter layout and ordering', () => {
  it('defaults text, title, and description to full width', () => {
    expect(isFullWidthField({ name: 'summary', type: 'text', required: false })).toBe(true);
    expect(isFullWidthField({ name: 'title', type: 'string', required: false })).toBe(true);
    expect(isFullWidthField({ name: 'description', type: 'string', required: false })).toBe(true);
    expect(isFullWidthField({ name: 'tags', type: 'list', required: false })).toBe(false);
    expect(isFullWidthField({ name: 'summary', type: 'text', required: false, fullWidth: false })).toBe(false);
  });

  it('moves fields without mutating the original list', () => {
    const fields: FrontmatterField[] = [
      { name: 'a', type: 'string', required: false },
      { name: 'b', type: 'string', required: false },
      { name: 'c', type: 'string', required: false },
    ];
    expect(moveFrontmatterField(fields, 0, 2).map((field) => field.name)).toEqual(['b', 'c', 'a']);
    expect(moveFrontmatterField(fields, 2, 0).map((field) => field.name)).toEqual(['c', 'a', 'b']);
    expect(fields.map((field) => field.name)).toEqual(['a', 'b', 'c']);
  });

  it('rejects invalid default values', () => {
    expect(
      validateFrontmatterFields([
        { name: 'order', type: 'number', required: false, defaultValue: 'not-a-number' },
        { name: 'published', type: 'date', required: false, defaultValue: '2026/01/01' },
        { name: 'created', type: 'datetime', required: false, defaultValue: '2026/01/01' },
        { name: 'draft', type: 'boolean', required: false, defaultValue: 'yes' },
      ]).map((issue) => issue.message),
    ).toEqual(
      expect.arrayContaining([
        '默认值不是有效的 number',
        '默认值不是有效的 date',
        '默认值不是有效的 datetime',
        '默认值不是有效的 boolean',
      ]),
    );
    expect(validateFrontmatterFields([{ name: 'summary', type: 'text', required: false, defaultValue: '任意文本' }])).toEqual(
      [],
    );
  });

  it('allows an unchanged legacy date default and rejects edits outside the date format', () => {
    const original: FrontmatterField[] = [
      { name: 'published', type: 'date', required: false, defaultValue: '2024-01-01 00:00:00' },
    ];
    expect(validateFrontmatterFields(cloneFrontmatterFields(original), original)).toEqual([]);
    expect(
      validateFrontmatterFields(
        [{ name: 'published', type: 'date', required: false, defaultValue: '2024-02-02 00:00:00' }],
        original,
      ).map((issue) => issue.message),
    ).toEqual(expect.arrayContaining(['默认值不是有效的 date']));
  });

  it('enforces enum candidate count and length limits', () => {
    const tooMany = Array.from({ length: 101 }, (_, index) => `option-${index}`);
    expect(
      validateFrontmatterFields([{ name: 'status', type: 'enum', required: false, options: tooMany }]).map(
        (issue) => issue.message,
      ),
    ).toEqual(expect.arrayContaining(['候选值最多 100 个']));

    expect(
      validateFrontmatterFields([{ name: 'status', type: 'enum', required: false, options: ['x'.repeat(201)] }]).map(
        (issue) => issue.message,
      ),
    ).toEqual(expect.arrayContaining(['候选值不能超过 200 个字符']));

    const parsed = settingsSchema.safeParse({
      ...defaultSettings,
      frontmatter: {
        fields: [{ name: 'status', type: 'enum', required: false, options: tooMany }],
      },
    });
    expect(parsed.success).toBe(false);
  });

  it('keeps optional field config compatible with old saved settings', () => {
    const parsed = settingsSchema.safeParse({
      ...defaultSettings,
      frontmatter: {
        fields: [
          { name: 'description', type: 'string', required: false },
          { name: 'summary', type: 'text', required: false, fullWidth: false, defaultValue: 'x' },
        ],
      },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.frontmatter.fields[0]).toEqual({ name: 'description', type: 'string', required: false });
    expect(parsed.data.frontmatter.fields[1]).toEqual({
      name: 'summary',
      type: 'text',
      required: false,
      fullWidth: false,
      defaultValue: 'x',
    });
  });

  it('parses descriptions and enum candidates from saved settings', () => {
    const parsed = settingsSchema.safeParse({
      ...defaultSettings,
      frontmatter: {
        fields: [
          {
            name: 'status',
            type: 'enum',
            required: false,
            description: '发布状态',
            options: ['draft', 'live'],
            defaultValue: 'draft',
          },
        ],
      },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.frontmatter.fields[0]).toEqual({
      name: 'status',
      type: 'enum',
      required: false,
      description: '发布状态',
      options: ['draft', 'live'],
      defaultValue: 'draft',
    });
  });
});
