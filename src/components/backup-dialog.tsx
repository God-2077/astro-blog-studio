import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { FileWarning, History } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { type DraftBoxItem, draftKey, draftPreview } from '@/lib/drafts/box';
import { useActiveLocale, useT } from '@/lib/i18n/react';
import { formatInTimeZone } from '@/lib/utils/date';

interface BackupDialogProps {
  backup: DraftBoxItem;
  candidates: DraftBoxItem[];
  timezone: string;
  select: (item: DraftBoxItem) => void;
  open: boolean;
  /** false on the lost-draft page, where there is no remote version to inspect. */
  allowDefer: boolean;
  remoteChanged: boolean;
  comparison?: string;
  savedAtLabel: string;
  charCount: number;
  onRestore: () => void;
  onDiscard: () => void;
  onDefer: () => void;
}

/**
 * Reminds the user that a previous editing session left incomplete work on this
 * device. Restore is the primary action, but "later" must remain a real exit so
 * the user can inspect the remote file first; later edits use a separate session.
 */
export function BackupDialog({
  backup,
  candidates,
  timezone,
  select,
  open,
  allowDefer,
  remoteChanged,
  comparison,
  savedAtLabel,
  charCount,
  onRestore,
  onDiscard,
  onDefer,
}: BackupDialogProps) {
  const t = useT();
  const locale = useActiveLocale();
  const actedRef = useRef(false);

  useEffect(() => {
    if (open) actedRef.current = false;
  }, [open]);

  const handleOpenChange = (next: boolean): void => {
    if (next) return;
    if (actedRef.current) {
      actedRef.current = false;
      return;
    }
    if (allowDefer) onDefer();
  };

  return (
    <AlertDialog.Root open={open} onOpenChange={handleOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-[var(--abs-overlay)] backdrop-blur-[2px]" />
        <AlertDialog.Content
          className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100vh-24px)] w-[min(520px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border-[1.5px] border-edge bg-paper p-5 shadow-pop outline-none"
          onEscapeKeyDown={(event) => {
            if (!allowDefer) event.preventDefault();
          }}
        >
          <p className="flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.18em] text-sakura">
            <History aria-hidden className="size-3" />
            {t('editor.backup.dialog.eyebrow')}
          </p>
          <AlertDialog.Title className="mt-1 font-display text-[20px] font-bold">
            {t('editor.backup.dialog.title')}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-1 text-[11px] leading-relaxed text-muted">
            {backup.isNew ? t('editor.backup.dialog.newDescription') : t('editor.backup.dialog.editDescription')}
          </AlertDialog.Description>

          <div className="mt-3 grid gap-2">
            {candidates.map((row) => (
              <button
                key={draftKey(row)}
                type="button"
                aria-pressed={row === backup}
                className="min-w-0 rounded-xl border border-line p-2 text-left text-xs aria-pressed:border-sakura aria-pressed:bg-blush-2"
                onClick={() => select(row)}
              >
                <time className="block font-mono text-[10px]">{formatInTimeZone(new Date(row.savedAt), timezone)}</time>
                <span className="line-clamp-3 break-all">{draftPreview(row)}</span>
              </button>
            ))}
          </div>
          <dl className="mt-3 grid grid-cols-[64px_minmax(0,1fr)] gap-x-2 gap-y-1 rounded-xl border border-dashed border-line bg-paper-2 px-3 py-2 font-mono text-[10px]">
            {comparison ? (
              <dd className="col-span-2">{comparison}</dd>
            ) : (
              <>
                <dt className="text-muted">{t('editor.backup.dialog.savedAt')}</dt>
                <dd>{savedAtLabel}</dd>
              </>
            )}
            <dt className="text-muted">{t('editor.backup.dialog.charCount')}</dt>
            <dd>{charCount.toLocaleString(locale)}</dd>
            <dt className="text-muted">{t('editor.backup.dialog.path')}</dt>
            <dd className="break-all">{backup.path}</dd>
          </dl>

          {remoteChanged ? (
            <p className="mt-3 flex items-start gap-1.5 rounded-lg border border-danger/30 bg-[var(--abs-danger-surface)] px-3 py-2 text-[10.5px] leading-relaxed text-danger">
              <FileWarning aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {t('editor.backup.dialog.remoteChanged')}
            </p>
          ) : null}

          <p className="mt-3 text-[10px] leading-relaxed text-muted">{t('editor.backup.dialog.privacy')}</p>

          <div className="mt-4 flex flex-wrap justify-end gap-2">
            {allowDefer ? (
              <AlertDialog.Cancel className="abs-btn abs-btn-ghost text-[11px]">
                {t('editor.backup.dialog.later')}
              </AlertDialog.Cancel>
            ) : null}
            <button
              type="button"
              className="abs-btn abs-btn-ghost border-danger/40 text-[11px] text-danger"
              onClick={() => {
                actedRef.current = true;
                onDiscard();
              }}
            >
              {t('editor.backup.dialog.discard')}
            </button>
            <AlertDialog.Action
              className="abs-btn text-[11px]"
              onClick={() => {
                actedRef.current = true;
                onRestore();
              }}
            >
              {t('editor.backup.dialog.restore')}
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
