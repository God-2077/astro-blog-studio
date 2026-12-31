import { CalendarClock } from 'lucide-react';
import { Fragment, useId } from 'react';
import { Field } from '@/components/ui';
import {
  type FrontmatterField,
  type FrontmatterFormValue,
  type FrontmatterFormValues,
  isDateFieldType,
  isEnumFieldType,
  isFullWidthField,
  knownFieldHint,
  normalizeFieldOptions,
} from '@/lib/frontmatter/fields';
import { useT } from '@/lib/i18n/react';
import { cn } from '@/lib/utils/cn';
import { dateOnlyInTimeZone, formatInTimeZone } from '@/lib/utils/date';

interface FrontmatterFormProps {
  fields: readonly FrontmatterField[];
  values: FrontmatterFormValues;
  errors: Record<string, string>;
  timezone: string;
  onChange: (name: string, value: FrontmatterFormValue) => void;
}

function splitSelected(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function fieldHint(field: FrontmatterField, t: ReturnType<typeof useT>): string | undefined {
  const description = field.description?.trim();
  const parts: string[] = [];
  if (description) parts.push(description);
  if (field.type === 'list') {
    const categoryHint = field.name === 'categories' ? knownFieldHint('categories', 'list') : undefined;
    parts.push(categoryHint ? `${t('editor.form.listHint')}；${categoryHint}` : t('editor.form.listHint'));
  }
  if (field.type === 'enum-list') parts.push(t('editor.form.multiSelectHint'));
  if (!description && field.name !== 'categories') {
    const hint = field.hintKey ? t(field.hintKey) : knownFieldHint(field.name, field.type);
    if (hint) parts.push(hint);
  }
  return parts.length ? parts.join('；') : undefined;
}

/** 连续的布尔字段共用一组列，保留设置里的字段顺序。 */
function groupFields(fields: readonly FrontmatterField[]): [FrontmatterField, ...FrontmatterField[]][] {
  const groups: [FrontmatterField, ...FrontmatterField[]][] = [];
  for (const field of fields) {
    const previous = groups.at(-1);
    if (field.type === 'boolean' && previous?.[0].type === 'boolean') previous.push(field);
    else groups.push([field]);
  }
  return groups;
}

function BooleanField({
  field,
  checked,
  error,
  onChange,
}: {
  field: FrontmatterField;
  checked: boolean;
  error: string | undefined;
  onChange: FrontmatterFormProps['onChange'];
}) {
  const t = useT();
  const id = useId();
  const hint = fieldHint(field, t);
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;

  return (
    <div className={cn('min-w-0', isFullWidthField(field) && 'col-span-full')}>
      <label className="abs-frontmatter-check">
        <input
          type="checkbox"
          className="size-4 shrink-0 accent-[var(--abs-sakura)]"
          checked={checked}
          onChange={(event) => onChange(field.name, event.target.checked)}
          aria-label={field.name}
          aria-describedby={[hintId, errorId].filter(Boolean).join(' ') || undefined}
          aria-invalid={error ? true : undefined}
        />
        <span className="font-mono text-[12px] [overflow-wrap:anywhere]">
          {Array.from(field.name.matchAll(/[^_]+_*|_+/g), ({ 0: part, index }) => (
            <Fragment key={index}>
              {index > 0 ? <wbr /> : null}
              {part}
            </Fragment>
          ))}
          {field.required ? <span aria-hidden> *</span> : null}
        </span>
      </label>
      {hint ? (
        <p id={hintId} className="abs-frontmatter-check-detail text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="abs-frontmatter-check-detail text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function FrontmatterForm({ fields, values, errors, timezone, onChange }: FrontmatterFormProps) {
  const t = useT();
  if (fields.length === 0) {
    return (
      <p className="mt-2 rounded-lg border border-dashed border-line bg-paper-2 px-3 py-2 text-[10.5px] leading-relaxed text-muted">
        {t('editor.form.empty')}
      </p>
    );
  }

  return (
    <div className="mt-2 grid gap-2 sm:grid-cols-2">
      {groupFields(fields).map(([field, ...otherFields]) => {
        if (field.type === 'boolean') {
          return (
            <div key={field.name} className="abs-frontmatter-booleans sm:col-span-2">
              {[field, ...otherFields].map((booleanField) => (
                <BooleanField
                  key={booleanField.name}
                  field={booleanField}
                  checked={values[booleanField.name] === true}
                  error={errors[booleanField.name]}
                  onChange={onChange}
                />
              ))}
            </div>
          );
        }

        const value = values[field.name];
        const text = typeof value === 'string' ? value : '';
        const error = errors[field.name];
        const label = `${field.name}${field.required ? ' *' : ''}`;
        const fullWidth = isFullWidthField(field);
        const hint = fieldHint(field, t);
        const errorNode = error ? (
          <small className="text-[10px] text-danger" role="alert">
            {error}
          </small>
        ) : null;

        if (isDateFieldType(field.type)) {
          const fillNow = (): void => {
            const now = new Date();
            onChange(field.name, field.type === 'date' ? dateOnlyInTimeZone(now, timezone) : formatInTimeZone(now, timezone));
          };
          return (
            <div key={field.name} className={cn('abs-field', fullWidth && 'sm:col-span-2')}>
              <span>{label}</span>
              <div className="flex items-center gap-1.5">
                <input
                  aria-invalid={error ? true : undefined}
                  className="abs-input min-w-0 flex-1 font-mono text-[11px]"
                  value={text}
                  onChange={(event) => onChange(field.name, event.target.value)}
                  placeholder={field.type === 'date' ? 'YYYY-MM-DD' : 'YYYY-MM-DD HH:mm:ss'}
                  aria-label={field.name}
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="abs-icon-btn size-8 shrink-0"
                  onClick={fillNow}
                  aria-label={t('editor.form.fillNow')}
                  title={t('editor.form.fillNow')}
                >
                  <CalendarClock aria-hidden className="size-3.5" />
                </button>
              </div>
              {hint ? <small className="text-[10px] leading-relaxed text-muted">{hint}</small> : null}
              {errorNode}
            </div>
          );
        }

        const options = isEnumFieldType(field.type) ? normalizeFieldOptions(field.options) : [];

        if (field.type === 'enum-list' && options.length > 0) {
          const selected = splitSelected(text);
          const unknown = selected.filter((item) => !options.includes(item));
          const choices = [...new Set([...options, ...unknown])];
          const toggle = (option: string): void => {
            const next = selected.includes(option) ? selected.filter((item) => item !== option) : [...selected, option];
            onChange(field.name, next.join(', '));
          };
          return (
            <fieldset key={field.name} className={cn('abs-field m-0 min-w-0 border-0 p-0', fullWidth && 'sm:col-span-2')}>
              <legend className="abs-label p-0">{label}</legend>
              <div className="flex flex-wrap gap-1.5">
                {choices.map((option) => (
                  <label
                    key={option}
                    className={cn(
                      'flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-1 text-[10.5px] transition-colors',
                      selected.includes(option)
                        ? 'border-sakura bg-blush-2/50 text-ink'
                        : 'border-line-soft bg-paper text-ink-soft',
                    )}
                  >
                    <input
                      aria-invalid={error ? true : undefined}
                      type="checkbox"
                      className="size-3 accent-[var(--abs-sakura)]"
                      checked={selected.includes(option)}
                      onChange={() => toggle(option)}
                    />
                    {option}
                  </label>
                ))}
              </div>
              {hint ? <small className="text-[10px] leading-relaxed text-muted">{hint}</small> : null}
              {errorNode}
            </fieldset>
          );
        }

        if (field.type === 'enum' && options.length > 0) {
          return (
            <Field key={field.name} label={label} hint={hint} className={cn(fullWidth && 'sm:col-span-2')}>
              <select
                aria-invalid={error ? true : undefined}
                className="abs-select text-[11px]"
                value={text}
                onChange={(event) => onChange(field.name, event.target.value)}
                aria-label={field.name}
              >
                <option value="">{t('editor.form.selectPlaceholder')}</option>
                {options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
                {text && !options.includes(text) ? <option value={text}>{text}</option> : null}
              </select>
              {errorNode}
            </Field>
          );
        }

        return (
          <Field key={field.name} label={label} hint={hint} className={cn(fullWidth && 'sm:col-span-2')}>
            {isEnumFieldType(field.type) ? (
              <input
                aria-invalid={error ? true : undefined}
                className="abs-input font-mono text-[11px]"
                value={text}
                onChange={(event) => onChange(field.name, event.target.value)}
                placeholder={field.type === 'enum-list' ? t('editor.form.listPlaceholder') : undefined}
                spellCheck={false}
              />
            ) : field.type === 'number' ? (
              <input
                aria-invalid={error ? true : undefined}
                className="abs-input"
                type="number"
                step="any"
                value={text}
                onChange={(event) => onChange(field.name, event.target.value)}
              />
            ) : field.type === 'list' ? (
              <input
                aria-invalid={error ? true : undefined}
                className="abs-input font-mono text-[11px]"
                value={text}
                onChange={(event) => onChange(field.name, event.target.value)}
                placeholder={
                  field.name === 'categories' ? t('editor.form.categoriesPlaceholder') : t('editor.form.listPlaceholder')
                }
                spellCheck={false}
              />
            ) : field.type === 'text' ? (
              <textarea
                aria-invalid={error ? true : undefined}
                className="abs-textarea min-h-[64px] text-[12px]"
                rows={2}
                value={text}
                onChange={(event) => onChange(field.name, event.target.value)}
              />
            ) : (
              <input
                aria-invalid={error ? true : undefined}
                className="abs-input"
                type={field.name === 'password' ? 'password' : 'text'}
                value={text}
                onChange={(event) => onChange(field.name, event.target.value)}
                autoComplete="off"
                spellCheck={field.name !== 'password'}
              />
            )}
            {errorNode}
          </Field>
        );
      })}
    </div>
  );
}
