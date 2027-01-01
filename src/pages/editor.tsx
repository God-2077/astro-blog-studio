import { EditorView } from '@codemirror/view';
import * as AlarmDialog from '@radix-ui/react-alert-dialog';
import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import CodeMirror, { ExternalChange, type ReactCodeMirrorRef, Transaction } from '@uiw/react-codemirror';
import { ArrowLeft, ArrowUpRight, Check, FileWarning, MoveRight, Save, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { BackupDialog } from '@/components/backup-dialog';
import { confirmAction } from '@/components/confirm-toast';
import { FrontmatterForm } from '@/components/frontmatter-form';
import { MarkdownPreview } from '@/components/markdown-preview';
import { useResolvedTheme } from '@/components/theme-provider';
import { Badge, ErrorNote, Field, Spinner } from '@/components/ui';
import { useFile, useOnline } from '@/hooks/use-data';
import { type BackupSnapshot, useEditorBackup } from '@/hooks/use-editor-backup';
import { useParkPendingDraft } from '@/hooks/use-pending-draft';
import { useRepoManager } from '@/hooks/use-repo-manager';
import {
  type BackupRecord,
  backupCharCount,
  backupRemoteChanged,
  backupRepoKey,
  buildBackupText,
  restoreToEditorState,
} from '@/lib/backup/model';
import { readBackup } from '@/lib/backup/store';
import { daybookFieldsForPath } from '@/lib/daybook/model';
import { type DraftBoxItem, loadBox, removeItem, sessionToken } from '@/lib/drafts/box';
import { type DraftRecord, draftToBackup, recoverMissingDraft } from '@/lib/drafts/model';
import { readDraft, removeDraftVersion, writeDraft } from '@/lib/drafts/store';
import {
  buildFrontmatterPatch,
  buildNewPostDocument,
  type FrontmatterFormValue,
  type FrontmatterFormValues,
  formValuesFromData,
  missingRequiredFieldNames,
} from '@/lib/frontmatter/fields';
import { useGateway } from '@/lib/gateway/context';
import { isConnectionError, mapError } from '@/lib/github/errors';
import { MoveConflict } from '@/lib/github/move';
import { MAX_FILE_BYTES } from '@/lib/github/size';
import { useActiveLocale, useT } from '@/lib/i18n/react';
import {
  composeDocument,
  composeSourceDocument,
  type DocumentMeta,
  type ParsedDocument,
  parseDocument,
  parsePlainDocument,
  toEditingText,
  updateFrontmatterRaw,
} from '@/lib/markdown/document';
import { createEditorTheme, markdownEditorExtensions, plainTextEditorExtensions } from '@/lib/markdown/editor-theme';
import { renderCommitMessage, resolveCommitTitle } from '@/lib/paths/commit-message';
import { isMarkdownDocument, joinPath, normalizeRepoPath } from '@/lib/paths/paths';
import { repoProfileKey, repoTokenKey } from '@/lib/repos/identity';
import { formatInTimeZone } from '@/lib/utils/date';
import { useContent } from '@/stores/content';
import { useDrafts } from '@/stores/drafts';
import { useEditorGuard } from '@/stores/editor';
import { useLastCommit } from '@/stores/last-commit';
import { usePendingPost } from '@/stores/pending-post';
import { useSettings } from '@/stores/settings';

type EditorMode = 'form' | 'source';

/**
 * The route entry is keyed by file (and draft state): switching files unmounts
 * the previous session so its unsaved snapshot can be flushed before the new
 * state replaces it, and each entry checks local backups exactly once.
 */
export function EditorPage() {
  const [params] = useSearchParams();
  const { repo, mode, key } = useGateway();
  const profiles = useSettings((state) => state.repos);
  const requested = params.get('repo')?.trim().toLowerCase();
  const path = normalizeRepoPath(params.get('path') ?? '');
  const t = useT();
  if (!path || path.split('/').some((part) => part === '.' || part === '..') || /\p{Cc}/u.test(path)) {
    return <p role="alert">{t('editor.quick.invalid')}</p>;
  }
  if (requested !== undefined && requested !== repoTokenKey(repo)) {
    const target = mode === 'live' && profiles.find((profile) => repoTokenKey(profile) === requested);
    return target ? (
      <SwitchEditorRepo key={repoProfileKey(target)} target={repoProfileKey(target)} />
    ) : (
      <div className="abs-paper p-4" role="alert">
        {t('errors.repo.switchMissing')} {requested}
      </div>
    );
  }
  const isNew = params.get('new') === '1';
  const draftRequested = params.get('draft') === '1';
  return (
    <EditorSession
      key={`${key}|${path ?? ''}|${isNew ? 'new' : 'edit'}|${draftRequested ? 'draft' : 'live'}`}
      path={path}
      isNew={isNew}
      draftRequested={draftRequested}
    />
  );
}

function SwitchEditorRepo({ target }: { target: string }) {
  const { switchRepo } = useRepoManager();
  const t = useT();
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void switchRepo(target).catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : mapError(cause).message);
      });
    });
    return () => {
      cancelled = true;
    };
  }, [target, switchRepo]);
  return error ? <p role="alert">{error}</p> : <Spinner label={t('common.loadingEditor')} />;
}

function EditorSession({ path, isNew, draftRequested }: { path: string | null; isNew: boolean; draftRequested: boolean }) {
  const navigate = useNavigate();
  const { gateway, repo, config, key, mode } = useGateway();
  const settings = useSettings();
  const t = useT();
  const locale = useActiveLocale();
  const resolvedTheme = useResolvedTheme();
  /** Daybook files use the schema field set for their daily/post/pages folder; other repos stay configurable. */
  const fields = useMemo(
    () => (config.daybook && path ? daybookFieldsForPath(path) : settings.frontmatter.fields),
    [config.daybook, path, settings.frontmatter.fields],
  );
  const queryClient = useQueryClient();
  const setLastCommit = useLastCommit((state) => state.setCommit);
  const pendingDraft = usePendingPost((state) => state.draft);
  const file = useFile(isNew ? null : path);
  const [draftReady, setDraftReady] = useState(!draftRequested);
  const online = useOnline();
  const offline = mode === 'live' && !online;
  const syncFailed = useContent((state) => state.status === 'error');
  const [writeFailed, setWriteFailed] = useState(false);
  const showSaveDraft = draftRequested || offline || file.fromCache || (mode === 'live' && (syncFailed || writeFailed));
  const cacheNotified = useRef(false);
  useEffect(() => {
    if (!file.fromCache || !draftReady || cacheNotified.current) return;
    cacheNotified.current = true;
    toast.info(t('editor.cachedTitle'), { description: t('editor.cachedDescription') });
  }, [file.fromCache, draftReady, t]);
  /** Non .md/.mdx files are edited as one plain-text buffer, never as a document. */
  const plainText = path ? !isMarkdownDocument(path) : false;

  const [body, setBody] = useState('');
  const [rawInner, setRawInner] = useState('');
  const [hasFrontmatter, setHasFrontmatter] = useState(true);
  const [meta, setMeta] = useState<DocumentMeta>({ eol: '\n', mixed: false, bom: false, trailingNewline: true });
  const [form, setForm] = useState<FrontmatterFormValues>({});
  const [originalData, setOriginalData] = useState<Record<string, unknown>>({});
  const [loadedSha, setLoadedSha] = useState('');
  const [fmError, setFmError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [draftLost, setDraftLost] = useState(false);
  const [dirty, setDirty] = useState(false);
  /** Set only by an explicit "save draft" action; suppresses the leave prompt until the next edit. */
  const [draftSaved, setDraftSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [stamping, setStamping] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [messageEdited, setMessageEdited] = useState(false);
  const messageSourceRef = useRef('');
  const [conflictOpen, setConflictOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState('');
  const [moveConflict, setMoveConflict] = useState<MoveConflict | null>(null);
  const [confirmMove, setConfirmMove] = useState(false);
  const moveCancel = useRef<HTMLButtonElement>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const movingRef = useRef(false);
  const moveTargetInputRef = useRef<HTMLInputElement>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editorMode, setEditorMode] = useState<EditorMode>(plainText ? 'source' : 'form');
  const editor = useRef<ReactCodeMirrorRef>(null);
  const [previewTab, setPreviewTab] = useState(false);
  const [fullPreview, setFullPreview] = useState(false);
  const tabbed = !plainText && settings.editor.layout === 'tabs';
  const previewActive = tabbed && previewTab;
  const [sourceText, setSourceText] = useState('');
  const [originalText, setOriginalText] = useState('');
  const [pristine, setPristine] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(null);
  const [draftSaving, setDraftSaving] = useState(false);
  /** Set when a restored new-post backup was in source mode; consumed by the load effect. */
  const pendingNewRestoreRef = useRef<{ path: string; sourceText: string } | null>(null);
  /** The draft box record chosen in the dashboard; consumed once by the load effect. */
  const openedDraftRef = useRef<DraftRecord | null>(null);
  /** This session's content came from the draft box, so committing retires it. */
  const selected = useRef<DraftBoxItem | null>(null);
  const explicit = useRef<DraftRecord | null>(null);
  const [params, setParams] = useSearchParams();
  const [requestedSession] = useState(() => params.get('session'));
  const [unmodifiedRestore, setUnmodifiedRestore] = useState(false);
  const effectiveDirty = dirty && !draftSaved;

  useEffect(() => {
    if (!moveOpen) return;
    moveTargetInputRef.current?.focus();
  }, [moveOpen]);

  useEffect(() => {
    if (!path) return;
    if (!draftReady) return;
    const source = isNew ? pendingDraft : file.data ? { path: file.data.path, text: file.data.text } : null;
    if (isNew && (!source || source.path !== path)) {
      setDraftLost(true);
      return;
    }
    if (!source) return;

    const parsed = plainText ? parsePlainDocument(source.text) : parseDocument(source.text);
    setDraftLost(false);
    setRawInner(plainText ? '' : parsed.frontmatterRaw);
    setHasFrontmatter(parsed.hasFrontmatter);
    setMeta(parsed.meta);
    setBody(parsed.body.replace(/\r\n?/g, '\n'));
    setForm(plainText ? {} : formValuesFromData(fields, parsed.data));
    setOriginalData(plainText ? {} : parsed.data);
    setFmError(plainText ? null : (parsed.frontmatterError ?? null));
    setFieldErrors({});
    setLoadedSha(isNew ? '' : (file.data?.sha ?? ''));
    setDirty(isNew);
    setConflictOpen(false);
    setSaveOpen(false);
    setOriginalText(source.text);
    setSourceText(toEditingText(source.text));
    const pendingNewRestore = pendingNewRestoreRef.current;
    if (isNew && pendingNewRestore?.path === path) {
      pendingNewRestoreRef.current = null;
      setSourceText(pendingNewRestore.sourceText);
      setEditorMode('source');
    }
    setPristine(true);

    const openedDraft = openedDraftRef.current;
    if (openedDraft && openedDraft.isNew === isNew && normalizeRepoPath(openedDraft.path) === normalizeRepoPath(path)) {
      openedDraftRef.current = null;
      const restored = restoreToEditorState(draftToBackup(openedDraft), source.text, { plainText, fields });
      setRawInner(restored.rawInner);
      setHasFrontmatter(restored.hasFrontmatter);
      setBody(restored.body);
      setForm({ ...restored.form });
      setFmError(restored.fmError);
      setSourceText(restored.sourceText);
      setOriginalData(plainText ? {} : isNew ? parseDocument(`---\n${restored.rawInner}\n---\n`).data : restored.originalData);
      setLoadedSha(isNew ? '' : restored.loadedSha);
      setEditorMode(restored.mode);
      setDirty(true);
      setPristine(false);
      setUnmodifiedRestore(true);
      setDraftSavedAt(openedDraft.savedAt);
    }
  }, [isNew, pendingDraft, file.data, path, fields, draftReady, plainText]);

  const sourceActive = plainText || editorMode === 'source';
  const sourceParsed: ParsedDocument = useMemo(
    () => (plainText ? parsePlainDocument(sourceText, meta) : parseDocument(sourceText)),
    [plainText, sourceText, meta],
  );
  const frontmatterData = sourceActive ? sourceParsed.data : originalData;
  const effectiveBody = sourceActive ? sourceParsed.body : body;
  const yamlBroken = plainText ? false : sourceActive ? Boolean(sourceParsed.frontmatterError) : Boolean(fmError);
  const missingRequired = plainText ? [] : sourceActive ? missingRequiredFieldNames(fields, sourceParsed.data) : [];

  const currentTitle = plainText
    ? ''
    : sourceActive
      ? typeof sourceParsed.data.title === 'string'
        ? sourceParsed.data.title.trim()
        : ''
      : (typeof form.title === 'string' ? form.title.trim() : '') ||
        (typeof originalData.title === 'string' ? originalData.title.trim() : '');
  const messageSourceKey = `${path ?? ''}|${isNew}|${settings.commit.create}|${settings.commit.update}|${config.timezone}`;
  const defaultMessage = useMemo(() => {
    if (!path) return '';
    const template = isNew ? settings.commit.create : settings.commit.update;
    return renderCommitMessage(template, {
      path,
      action: isNew ? 'create' : 'update',
      date: formatInTimeZone(new Date(), config.timezone),
      title: resolveCommitTitle(currentTitle, path),
    });
  }, [path, isNew, settings.commit.create, settings.commit.update, config.timezone, currentTitle]);

  useEffect(() => {
    if (messageSourceRef.current !== messageSourceKey) {
      messageSourceRef.current = messageSourceKey;
      setMessageEdited(false);
      setMessage(defaultMessage);
    } else if (!messageEdited) {
      setMessage(defaultMessage);
    }
  }, [messageSourceKey, defaultMessage, messageEdited]);

  useEffect(() => {
    if (!effectiveDirty) return;
    const handler = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [effectiveDirty]);

  useEffect(() => {
    useEditorGuard.getState().setDirty(effectiveDirty);
    return () => useEditorGuard.getState().setDirty(false);
  }, [effectiveDirty]);

  const backupEnabled = settings.editor.backupUnsaved;
  const repoKey = backupRepoKey(mode, repo);

  // Opening from the draft box: read the explicit draft once, then let the
  // load effect apply its full editor state over the remote/pending source.
  useEffect(() => {
    if (!draftRequested || !path) return;
    let cancelled = false;
    void loadBox(repoKey, true, path).then((items) => {
      if (cancelled) return;
      const chosen = items.find(
        (row) =>
          row.path === path && row.isNew === isNew && (requestedSession === null || sessionToken(row) === requestedSession),
      );
      if (chosen && chosen.isNew === isNew && normalizeRepoPath(chosen.path) === normalizeRepoPath(path)) {
        selected.current = chosen;
        openedDraftRef.current = chosen;
        setDraftSavedAt(chosen.savedAt);
        if (chosen.isNew) {
          const live = usePendingPost.getState().draft;
          if (!live || normalizeRepoPath(live.path) !== normalizeRepoPath(chosen.path)) {
            usePendingPost.getState().setDraft({ path: chosen.path, text: chosen.text });
          }
        }
      }
      setDraftReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [draftRequested, path, repoKey, isNew, requestedSession]);

  const backupSnapshot = useMemo<BackupSnapshot | null>(() => {
    if (!backupEnabled || !path || !dirty || draftLost) return null;
    const snapshotMode = sourceActive ? 'source' : 'form';
    return {
      path,
      isNew,
      baseSha: isNew ? '' : loadedSha,
      mode: snapshotMode,
      text: buildBackupText({
        mode: snapshotMode,
        sourceText,
        meta,
        rawInner,
        body,
        hasFrontmatter,
        fields,
        form,
        originalData,
      }),
      state: { body, rawInner, hasFrontmatter, fmError, form, sourceText },
    };
  }, [
    backupEnabled,
    path,
    dirty,
    draftLost,
    isNew,
    loadedSha,
    sourceActive,
    sourceText,
    meta,
    rawInner,
    body,
    hasFrontmatter,
    fmError,
    form,
    fields,
    originalData,
  ]);

  const backup = useEditorBackup({
    enabled: backupEnabled,
    repoKey,
    path,
    isNew,
    ready: isNew || Boolean(file.data),
    // Opening a draft is an explicit choice; a crash backup must not cover it.
    skipPrompt: (isNew && pendingDraft?.path === path) || draftRequested,
    snapshot: backupSnapshot,
    unmodifiedRestore,
  });

  useEffect(() => {
    if (isNew && pendingDraft?.path === path && draftReady) usePendingPost.setState({ sessionId: backup.sessionId });
  }, [isNew, pendingDraft, path, draftReady, backup.sessionId]);

  // 从草稿箱进入后，刷新应指向本次编辑已持久化的副本，不能重新打开旧版本。
  useEffect(() => {
    if (!draftRequested || (!draftSaved && backup.status !== 'saved') || params.get('session') === backup.sessionId) return;
    const next = new URLSearchParams(params);
    next.set('session', backup.sessionId);
    setParams(next, { replace: true });
  }, [draftRequested, draftSaved, backup.status, backup.sessionId, params, setParams]);

  const backupFailureNotified = useRef(false);
  useEffect(() => {
    if (backup.status !== 'failed' || backupFailureNotified.current) return;
    backupFailureNotified.current = true;
    toast.error(t('editor.backup.failedTitle'), {
      description: backup.failure === 'too-large' ? t('editor.backup.failedTooLarge') : t('editor.backup.failedStorage'),
    });
  }, [backup.status, backup.failure, t]);

  const extraFields = useMemo(() => {
    const configured = new Set(fields.map((field) => field.name));
    return Object.keys(frontmatterData).filter((field) => !configured.has(field));
  }, [frontmatterData, fields]);

  const isTrue = (name: string): boolean => (sourceActive ? frontmatterData[name] === true : form[name] === true);

  const markDirty = (): void => {
    setUnmodifiedRestore(false);
    setDirty(true);
    setDraftSaved(false);
    setPristine(false);
    setSaveOpen(false);
  };

  const leaveEditor = async (): Promise<void> => {
    if (effectiveDirty) {
      const leave = await confirmAction(t('editor.leave.title'), {
        description: t('editor.leave.description'),
        confirmLabel: t('editor.leave.confirm'),
        cancelLabel: t('editor.leave.cancel'),
        danger: true,
      });
      if (!leave) return;
    }
    navigate('/');
  };

  const updateField = (name: string, value: FrontmatterFormValue): void => {
    setForm((previous) => ({ ...previous, [name]: value }));
    setFieldErrors((previous) => {
      if (!previous[name]) return previous;
      const next = { ...previous };
      delete next[name];
      return next;
    });
    markDirty();
  };

  const buildText = (
    options: { autoUpdatedAt?: boolean; invalidAsEmpty?: boolean } = {},
  ): {
    text: string;
    errors: Record<string, string>;
  } => {
    if (sourceActive) {
      // Source mode writes the whole file back, byte for byte apart from BOM/EOL.
      return { text: composeSourceDocument({ text: sourceText, meta }), errors: {} };
    }
    if (fmError) {
      return {
        text: composeDocument({ meta, frontmatterRaw: rawInner, body, includeFrontmatter: hasFrontmatter }),
        errors: {},
      };
    }
    const autoUpdatedAt =
      options.autoUpdatedAt !== false && settings.editor.updateUpdatedAt && dirty
        ? formatInTimeZone(new Date(), config.timezone)
        : undefined;
    const { patch, errors } = buildFrontmatterPatch(fields, form, originalData, {
      autoUpdatedAt,
      invalidAsEmpty: options.invalidAsEmpty,
    });
    if (Object.keys(errors).length) return { text: '', errors };
    let raw: string;
    try {
      raw = updateFrontmatterRaw(rawInner, patch);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(message, { description: t('editor.editorMode.sourceTitle') });
      return { text: '', errors: { $yaml: message } };
    }
    return {
      text: composeDocument({
        meta,
        frontmatterRaw: raw,
        body,
        includeFrontmatter: hasFrontmatter || Object.keys(patch).length > 0,
      }),
      errors: {},
    };
  };

  const switchToSource = (): void => {
    if (plainText || sourceActive) return;
    let text = originalText;
    if (!pristine) {
      // Source mode is a whole-file buffer: invalid fields are written as empty
      // instead of blocking the switch and surfacing a form error.
      const result = buildText({ autoUpdatedAt: false, invalidAsEmpty: true });
      if (result.errors.$yaml) return;
      text = result.text;
      setFieldErrors({});
    }
    setSourceText(toEditingText(text));
    setEditorMode('source');
  };

  const switchToForm = (): void => {
    if (plainText || !sourceActive) return;
    const parsed = parseDocument(sourceText);
    setRawInner(parsed.frontmatterRaw);
    setHasFrontmatter(parsed.hasFrontmatter);
    setBody(parsed.body.replace(/\r\n?/g, '\n'));
    setForm(formValuesFromData(fields, parsed.data));
    setOriginalData(parsed.data);
    setFmError(parsed.frontmatterError ?? null);
    setFieldErrors({});
    setEditorMode('form');
  };

  const handleRestoreBackup = (record: BackupRecord): void => {
    setUnmodifiedRestore(true);
    setDraftSaved(false);
    if (record.isNew) {
      const pendingSourceText = plainText
        ? toEditingText(record.text)
        : record.mode === 'source'
          ? record.state.sourceText
          : null;
      pendingNewRestoreRef.current =
        pendingSourceText !== null ? { path: path ?? record.path, sourceText: pendingSourceText } : null;
      usePendingPost.getState().setDraft({ path: path ?? record.path, text: record.text });
      setDraftLost(false);
      backup.acknowledgeRestored();
      toast.success(t('editor.backup.restoredNewTitle'), { description: t('editor.backup.restoredNewDescription') });
      return;
    }

    const remoteText = file.data?.text ?? originalText;
    const restored = restoreToEditorState(record, remoteText, { plainText, fields });
    setBody(restored.body);
    setRawInner(restored.rawInner);
    setHasFrontmatter(restored.hasFrontmatter);
    setFmError(restored.fmError);
    setForm({ ...restored.form });
    setSourceText(restored.sourceText);
    setOriginalData(restored.originalData);
    setLoadedSha(restored.loadedSha);
    setEditorMode(restored.mode);
    setDirty(true);
    setPristine(false);
    setSaveOpen(false);
    setConflictOpen(false);
    setMoveOpen(false);
    setFieldErrors({});
    backup.acknowledgeRestored();
    toast.success(t('editor.backup.restoredTitle'), { description: t('editor.backup.restoredDescription') });
  };

  const handleDiscardBackup = async (): Promise<void> => {
    if (!(await backup.discard())) {
      toast.error(t('dashboard.drafts.removeFailedTitle'));
      return;
    }
    toast.success(t('editor.backup.discarded'));
  };

  const handleDeferBackup = (): void => {
    backup.defer();
  };

  /** After a commit/move/delete the explicit local draft is obsolete. */
  const clearLocalDraft = async (): Promise<void> => {
    if (!path) return;
    if (explicit.current) await removeDraftVersion(explicit.current).catch(() => false);
    if (selected.current) await removeItem(selected.current).catch(() => false);
    explicit.current = null;
    selected.current = null;
    setDraftSavedAt(null);
  };

  const handleSaveDraft = async (): Promise<void> => {
    if (!path || draftSaving) return;
    setDraftSaving(true);
    try {
      const text = buildBackupText({
        mode: plainText ? 'source' : editorMode,
        sourceText,
        meta,
        rawInner,
        body,
        hasFrontmatter,
        fields,
        form,
        originalData,
      });
      const record: DraftRecord = {
        sessionId: backup.sessionId,
        version: 1,
        repoKey,
        path,
        title: currentTitle || path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '') || t('editor.draft.noTitle'),
        isNew,
        baseSha: isNew ? '' : loadedSha,
        mode: plainText ? 'source' : editorMode,
        savedAt: Date.now(),
        size: text.length,
        text,
        state: { body, rawInner, hasFrontmatter, fmError, form, sourceText },
      };
      const result = await writeDraft(record);
      if (result === 'saved') {
        if (selected.current && (await removeItem(selected.current).catch(() => false))) selected.current = null;
        explicit.current = record;
        setDraftSavedAt(record.savedAt);
        setDraftSaved(true);

        useDrafts.getState().remember(record);
        toast.success(t('editor.draft.savedTitle'), {
          description: mode === 'demo' ? t('editor.draft.savedDemoDescription') : t('editor.draft.savedLiveDescription'),
        });
        return;
      }
      if (result === 'locked') {
        toast.error(t('editor.draft.lockedTitle'), { description: t('editor.draft.lockedDescription') });
        return;
      }
      if (result === 'too-large') {
        toast.error(t('editor.draft.tooLargeTitle'), { description: t('editor.draft.tooLargeDescription') });
        return;
      }
      toast.error(t('editor.draft.failedTitle'), { description: t('editor.draft.failedDescription') });
    } finally {
      setDraftSaving(false);
    }
  };

  const applySaved = async (result: { sha: string; contentSha?: string; htmlUrl?: string }, text: string): Promise<void> => {
    const wasNew = isNew;
    setWriteFailed(false);
    setDirty(false);
    setDraftSaved(false);
    setPristine(true);
    setOriginalText(text);
    setSourceText(toEditingText(text));
    // 表单保存会规范化结尾换行。立即同步差异，避免 CodeMirror 的延迟回填覆盖紧接着的勾选。
    const view = editor.current?.view;
    if (!sourceActive && view && view.state.doc.toString() === body) {
      const savedBody = parseDocument(text).body.replace(/\r\n?/g, '\n');
      const prefix = body.replace(/\n+$/, '').length;
      if (savedBody !== body && savedBody.replace(/\n+$/, '') === body.slice(0, prefix)) {
        view.dispatch({
          changes: { from: prefix, to: body.length, insert: savedBody.slice(prefix) },
          annotations: [ExternalChange.of(true), Transaction.addToHistory.of(false)],
        });
      }
    }
    setSaveOpen(false);
    setConflictOpen(false);
    setFieldErrors({});
    await backup.markSaved();
    await clearLocalDraft();
    if (result.contentSha) setLoadedSha(result.contentSha);
    if (path) {
      queryClient.setQueryData(['file', key, path], {
        path,
        text,
        sha: result.contentSha ?? loadedSha,
        size: new Blob([text]).size,
      });
    }
    await queryClient.invalidateQueries({ queryKey: ['tree', key] });
    setLastCommit({
      sha: result.sha,
      message,
      path: path ?? '',
      at: Date.now(),
      ...(result.htmlUrl ? { htmlUrl: result.htmlUrl } : {}),
    });
    if (wasNew) {
      navigate(`/edit?path=${encodeURIComponent(path ?? '')}`, { replace: true });
      usePendingPost.getState().clearDraft();
      toast.success(t('editor.commit.createdToast'));
    } else {
      toast.success(t('editor.commit.submittedToast'));
    }
  };

  const frontmatterSection = useRef<HTMLElement>(null);

  const reportInvalidFields = (errors: Record<string, string>): boolean => {
    if (errors.$yaml) return true;
    const first = fields.find((field) => Object.hasOwn(errors, field.name));
    if (!first) return false;
    setFieldErrors(errors);
    setPreviewTab(false);
    setSaveOpen(false);
    focusConfirm.current = false;
    toast.error(`${t('editor.frontmatter.invalidError')} · ${first.name}`, {
      description: t('editor.frontmatter.invalidDescription'),
    });
    // 等待行内错误渲染后再定位，避免布局变化把输入框移出视口。
    requestAnimationFrame(() => {
      const control = frontmatterSection.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      control?.focus({ preventScroll: true });
      control?.scrollIntoView({ block: 'center' });
    });
    return true;
  };

  const prepareWrite = async (text: string) => {
    if (new TextEncoder().encode(text).byteLength > MAX_FILE_BYTES) {
      const message = t('errors.live.fileTooLarge', { count: MAX_FILE_BYTES });
      if (moveOpen) setMoveError(message);
      else toast.error(message);
      return false;
    }
    return backup.checkpoint();
  };

  const performSave = async (overrideSha?: string): Promise<void> => {
    if (!path || offline || saving || draftSaving || moving) return;
    const { text, errors } = buildText();
    if (reportInvalidFields(errors)) return;
    setSaving(true);
    setStamping(true);
    window.setTimeout(() => setStamping(false), 900);
    try {
      if (!(await prepareWrite(text))) return;
      const result = await gateway.writeFile({
        path,
        text,
        message,
        branch: repo.defaultBranch,
        ...(isNew ? {} : { sha: overrideSha ?? loadedSha }),
      });
      await applySaved(result, text);
    } catch (caught) {
      const error = mapError(caught);
      if (error.code === 'CONFLICT') {
        if (isNew) {
          toast.error(t('editor.commit.nameConflictTitle'), { description: t('editor.commit.nameConflictDescription') });
        } else {
          setConflictOpen(true);
        }
      } else {
        if (isConnectionError(error)) setWriteFailed(true);
        toast.error(error.message, { description: error.detail });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSave = (): void => {
    if (!settings.commit.confirmBeforeCommit) void performSave();
    else if (!reportInvalidFields(buildText().errors)) {
      if (focusConfirm.current) stamp.current?.scrollIntoView({ block: 'nearest' });
      setSaveOpen(true);
    }
  };

  const handleOverwrite = async (): Promise<void> => {
    if (!path || isNew) return;
    const { text, errors } = buildText();
    if (reportInvalidFields(errors)) return;
    setSaving(true);
    try {
      if (!(await prepareWrite(text))) return;
      const latest = await gateway.readFile(path);
      const result = await gateway.writeFile({
        path,
        text,
        message,
        branch: repo.defaultBranch,
        sha: latest.sha,
      });
      await applySaved(result, text);
      toast.success(t('editor.commit.overwrittenToast'));
    } catch (caught) {
      toast.error(mapError(caught).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (!path || isNew) return;
    if (saving) return;
    setSaving(true);
    try {
      if (!(await backup.checkpoint())) return;
      await gateway.deleteFile({
        path,
        message: renderCommitMessage(settings.commit.delete, {
          path,
          action: 'delete',
          date: formatInTimeZone(new Date(), config.timezone),
          title: resolveCommitTitle(currentTitle, path),
        }),
        branch: repo.defaultBranch,
        sha: loadedSha,
      });
      queryClient.removeQueries({ queryKey: ['file', key, path], exact: true });
      await backup.markSaved();
      await clearLocalDraft();
      await queryClient.invalidateQueries({ queryKey: ['tree', key] });
      toast.success(t('editor.commit.deletedToast'));
      navigate('/');
    } catch (caught) {
      toast.error(mapError(caught).message);
    } finally {
      setSaving(false);
    }
  };

  const closeMoveDialog = (): void => {
    setMoveOpen(false);
    setMoveConflict(null);
    setConfirmMove(false);
    setMoving(false);
    setMoveError(null);
  };

  // 普通移动直接提交。冲突选项只打开确认页，最终确认才重新校验快照。
  useEffect(() => {
    if (moveConflict && !moving) moveCancel.current?.focus();
  }, [moveConflict, moving]);
  const moveLabel = moveConflict
    ? moveConflict.sourceChanged
      ? moveConflict.snapshot.target
        ? t('editor.move.both')
        : t('editor.move.ignore')
      : t('editor.move.overwrite')
    : t('editor.move.submit');
  const handleMove = async (): Promise<void> => {
    if (!path || isNew || movingRef.current) return;
    const target = joinPath(normalizeRepoPath(moveTarget));
    if (!target || target === path) {
      setMoveError(t('editor.move.samePath'));
      return;
    }
    if (moveConflict && !confirmMove) {
      moveCancel.current?.focus();
      setConfirmMove(true);
      return;
    }
    let request = moveConflict?.input;
    if (!request) {
      const { text, errors } = buildText();
      if (Object.keys(errors).length) {
        setMoveError(errors.$yaml ?? t('editor.frontmatter.invalidError'));
        return;
      }
      request = {
        from: path,
        to: target,
        text,
        branch: repo.defaultBranch,
        sha: loadedSha,
        message: renderCommitMessage(settings.commit.move, {
          path: target,
          oldPath: path,
          newPath: target,
          action: 'move',
          date: formatInTimeZone(new Date(), config.timezone),
          title: resolveCommitTitle(currentTitle, target),
        }),
      };
    }
    movingRef.current = true;
    setMoving(true);
    setMoveError(null);
    const toastId = toast.loading(t('editor.move.submitting'));
    try {
      if (!(await prepareWrite(request.text))) {
        toast.dismiss(toastId);
        return;
      }
      const result = await gateway.moveFile(request, moveConflict ?? undefined);
      setLastCommit({
        sha: result.sha,
        message: result.message,
        path: target,
        at: Date.now(),
        ...(result.htmlUrl ? { htmlUrl: result.htmlUrl } : {}),
      });
      for (const removed of [path, target]) queryClient.removeQueries({ queryKey: ['file', key, removed], exact: true });
      await backup.markSaved();
      await clearLocalDraft();
      await queryClient.invalidateQueries({ queryKey: ['tree', key] });
      toast.success(t('editor.commit.movedToast'), { id: toastId });
      closeMoveDialog();
      navigate(`/edit?path=${encodeURIComponent(target)}`);
    } catch (caught) {
      const error = mapError(caught);
      setConfirmMove(false);
      setMoveConflict(error instanceof MoveConflict ? error : null);
      if (error instanceof MoveConflict) {
        setMoveError(error.refreshed ? t('editor.move.changedAgain') : null);
        toast.dismiss(toastId);
        return;
      }
      const reason =
        error.code === 'CONFLICT' && error.status ? t('editor.move.changedAgain') : (error.detail ?? error.message);
      setMoveError(reason);
      toast.error(reason, { id: toastId });
    } finally {
      movingRef.current = false;
      setMoving(false);
    }
  };

  const candidate = backup.candidate;
  const park = useParkPendingDraft();
  const [creating, setCreating] = useState(false);
  const stamp = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const saveAfterExit = useRef(false);
  const focusConfirm = useRef(false);

  const saveByKeyboard = useCallback(() => {
    if (!stamp.current || stamp.current.disabled) return;
    focusConfirm.current = useSettings.getState().commit.confirmBeforeCommit;
    stamp.current.click();
  }, []);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      if (
        event.repeat ||
        event.isComposing ||
        saveOpen ||
        creating ||
        moving ||
        draftSaving ||
        document.querySelector('[role="dialog"]:not([data-abs-preview-full]),[role="alertdialog"],[data-abs-confirm]')
      )
        return;
      if (fullPreview) {
        saveAfterExit.current = true;
        setFullPreview(false);
      } else {
        saveByKeyboard();
      }
    }
    window.addEventListener('keydown', shortcut, true);
    return () => window.removeEventListener('keydown', shortcut, true);
  }, [saveOpen, creating, moving, draftSaving, fullPreview, saveByKeyboard]);

  useEffect(() => {
    if (!path || draftRequested || isNew) return;
    let active = true;
    void readDraft(repoKey, path)
      .then((record) => {
        if (active && record) setDraftSavedAt((previous) => previous ?? record.savedAt);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [repoKey, path, draftRequested, isNew]);

  const localTime = Math.max(candidate?.savedAt ?? 0, draftSavedAt ?? 0, backup.savedAt ?? 0);
  const remote = useQuery({
    queryKey: ['lastModified', key, path, file.data?.sha],
    queryFn: () => (path && gateway.lastModified ? gateway.lastModified(path) : null),
    enabled: Boolean(localTime && !isNew && file.data && !file.fromCache && !offline),
    retry: false,
    staleTime: 60000,
  });
  const compare = (time: number) =>
    t('editor.quick.comparison', {
      local: formatInTimeZone(new Date(time), config.timezone),
      remote:
        isNew || (file.error && mapError(file.error).code === 'NOT_FOUND')
          ? t('editor.quick.missing')
          : remote.data
            ? formatInTimeZone(new Date(remote.data), config.timezone)
            : remote.isFetching
              ? '…'
              : t('editor.quick.unknown'),
    });
  if (!path) return <Navigate to="/" replace />;
  const candidateSavedAtLabel = candidate ? formatInTimeZone(new Date(candidate.savedAt), config.timezone) : '';
  const candidateCharCount = candidate ? backupCharCount(candidate.text) : 0;
  const backupStatusLabel =
    backup.status === 'saved' && backup.savedAt
      ? t('editor.backup.savedAt', { time: formatInTimeZone(new Date(backup.savedAt), config.timezone).slice(11, 16) })
      : backup.status === 'pending'
        ? t('editor.backup.pending')
        : backup.status === 'failed'
          ? t('editor.backup.failed')
          : '';
  const draftUnavailable = isNew && (!pendingDraft || pendingDraft.path !== path);
  const waitingForDraft = draftRequested && !draftReady;

  if ((draftUnavailable && backup.checking) || waitingForDraft) {
    return (
      <div className="abs-paper p-6">
        <Spinner label={draftRequested ? t('editor.draft.reading') : t('editor.backup.checking')} />
      </div>
    );
  }

  if (draftUnavailable) {
    return (
      <>
        <div className="abs-paper mx-auto max-w-[620px] p-6">
          <p className="font-mono text-[9px] uppercase tracking-[0.18em] text-sakura">{t('editor.draft.lostEyebrow')}</p>
          <h1 className="mt-1 font-display text-[24px] font-bold">{t('editor.draft.lostTitle')}</h1>
          <p className="mt-2 text-[11.5px] leading-relaxed text-muted">{t('editor.draft.lostDescription')}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className="abs-btn abs-btn-primary text-[11px]" onClick={() => navigate('/')}>
              <ArrowLeft aria-hidden className="size-3.5" />
              {t('editor.draft.lostNew')}
            </button>
            <button type="button" className="abs-btn abs-btn-ghost text-[11px]" onClick={() => navigate('/?drafts=1')}>
              {t('editor.draft.lostOpenBox')}
            </button>
          </div>
        </div>
        {candidate ? (
          <BackupDialog
            backup={candidate}
            candidates={backup.candidates}
            timezone={config.timezone}
            select={backup.select}
            open={!backup.deferred}
            allowDefer={false}
            remoteChanged={false}
            savedAtLabel={candidateSavedAtLabel}
            charCount={candidateCharCount}
            onRestore={() => handleRestoreBackup(candidate)}
            onDiscard={handleDiscardBackup}
            onDefer={handleDeferBackup}
          />
        ) : null}
      </>
    );
  }

  if (!isNew && file.isLoading) {
    return (
      <div className="abs-paper p-6">
        <Spinner label={t('editor.readingFile')} />
      </div>
    );
  }

  if (!isNew && file.error) {
    return (
      <div className="space-y-3">
        <ErrorNote error={file.error} onRetry={() => void file.refetch()} />
        {localTime ? <p className="text-xs text-muted">{compare(localTime)}</p> : null}
        {mapError(file.error).code === 'NOT_FOUND' &&
        (mode === 'demo' || mapError(file.error).status === 404) &&
        repo.canPush ? (
          <button
            type="button"
            className="abs-btn break-all"
            disabled={creating || file.isFetching}
            onClick={async () => {
              setCreating(true);
              try {
                const [draft, saved] = await Promise.all([readDraft(repoKey, path), readBackup(repoKey, path)]);
                const recovered = recoverMissingDraft(selected.current ?? draft, selected.current ? null : saved);
                if (recovered) recovered.sessionId = crypto.randomUUID();
                if (
                  recovered &&
                  !(await confirmAction(t('editor.quick.recover'), { confirmLabel: t('editor.backup.restore') }))
                )
                  return;
                const pending = usePendingPost.getState().draft;
                if (pending?.path !== path && (await park()) === 'failed') {
                  toast.error(t('shell.newPost.errors.parkFailed'));
                  return;
                }
                const params = new URLSearchParams({ path, new: '1' });
                if (mode === 'live') params.set('repo', repoTokenKey(repo));
                if (recovered) {
                  if ((await writeDraft(recovered)) !== 'saved') {
                    toast.error(t('editor.draft.failedTitle'));
                    return;
                  }
                  useDrafts.getState().remember(recovered);
                  usePendingPost.getState().setDraft({ path, text: recovered.text });
                  params.set('draft', '1');
                  params.set('session', sessionToken(recovered));
                } else if (pending?.path !== path) {
                  const text = plainText
                    ? ''
                    : buildNewPostDocument(fields, {
                        title: resolveCommitTitle('', path),
                        date: formatInTimeZone(new Date(), config.timezone),
                      });
                  usePendingPost.getState().setDraft({ path, text });
                }
                navigate(`/edit?${params.toString()}`);
              } catch {
                toast.error(t('shell.newPost.errors.parkFailed'));
              } finally {
                setCreating(false);
              }
            }}
          >
            {t('editor.quick.create', { path })}
          </button>
        ) : null}
        <button type="button" className="abs-btn" onClick={() => navigate('/')}>
          <ArrowLeft aria-hidden className="size-3.5" />
          {t('editor.backToDashboard')}
        </button>
      </div>
    );
  }

  const preview =
    plainText || (tabbed && !previewActive) ? null : (
      <MarkdownPreview
        embedded={tabbed}
        editor={editor}
        buffer={sourceActive ? sourceText : body}
        body={effectiveBody}
        saving={saving}
        full={fullPreview}
        setFull={setFullPreview}
        afterClose={(event) => {
          if (!saveAfterExit.current) return;
          saveAfterExit.current = false;
          event.preventDefault();
          saveByKeyboard();
        }}
      />
    );
  const sheetLabel = t(
    plainText
      ? 'editor.editorMode.plainSheetLabel'
      : sourceActive
        ? 'editor.editorMode.sourceSheetLabel'
        : 'editor.editorMode.bodyLabel',
  );
  const words = effectiveBody.replace(/\s+/g, '').length;
  const fileName = path.slice(path.lastIndexOf('/') + 1);
  const githubUrl = isNew
    ? undefined
    : `${repo.htmlUrl}/blob/${repo.defaultBranch}/${path.split('/').map(encodeURIComponent).join('/')}`;
  const isDemo = mode === 'demo';
  const hasUpdatedField = fields.some(
    (field) => field.name === 'updated' && (field.type === 'date' || field.type === 'datetime'),
  );
  const updatedFieldHint = fieldErrors.updated
    ? t('editor.frontmatter.updatedFormatError')
    : settings.editor.updateUpdatedAt
      ? t('editor.frontmatter.updatedAutoHint')
      : t('editor.frontmatter.updatedManualHint');

  return (
    <div
      inert={saving || draftSaving || moving}
      aria-busy={saving}
      className={plainText || tabbed ? 'grid min-w-0 gap-3' : 'grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1fr)_360px]'}
    >
      <div className="min-w-0 space-y-3">
        <header className="abs-paper min-w-0 p-3">
          {localTime ? <p className="mb-2 font-mono text-[11px] text-muted">{compare(localTime)}</p> : null}
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex min-w-0 items-start gap-2">
              <button
                type="button"
                className="abs-icon-btn mt-0.5"
                onClick={() => void leaveEditor()}
                aria-label={t('editor.backToDashboard')}
              >
                <ArrowLeft aria-hidden className="size-3.5" />
              </button>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h1 className="truncate font-display text-[18px] font-bold leading-tight">{fileName}</h1>
                  {isNew ? (
                    <Badge tone="blush">{t('editor.status.uncommitted')}</Badge>
                  ) : dirty ? (
                    <Badge tone="blush">{t('editor.status.unsaved')}</Badge>
                  ) : (
                    <Badge tone="mint">{t('editor.status.saved')}</Badge>
                  )}
                  {isTrue('draft') ? <Badge tone="butter">{t('editor.status.draftBadge')}</Badge> : null}
                  {isTrue('sticky') ? <Badge tone="mint">{t('editor.status.stickyBadge')}</Badge> : null}
                  {yamlBroken ? <Badge tone="blush">{t('editor.status.yamlBadge')}</Badge> : null}
                </div>
                <p className="mt-0.5 truncate font-mono text-[9px] text-muted">{path}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {showSaveDraft ? (
                <button
                  type="button"
                  className="abs-btn abs-btn-ghost h-8 text-[10.5px]"
                  onClick={() => void handleSaveDraft()}
                  disabled={draftSaving || saving}
                  aria-busy={draftSaving}
                  title={t('editor.draft.saveTooltip')}
                >
                  <Save aria-hidden className="size-3" />
                  {draftSaving ? t('editor.draft.saving') : t('editor.draft.save')}
                </button>
              ) : null}
              {githubUrl ? (
                <a
                  className="abs-btn abs-btn-ghost h-8 text-[10.5px]"
                  href={githubUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  GitHub
                  <ArrowUpRight aria-hidden className="size-3" />
                </a>
              ) : null}
              {!isNew ? (
                <>
                  <button
                    type="button"
                    className="abs-btn abs-btn-ghost h-8 text-[10.5px]"
                    disabled={offline || draftSaving}
                    onClick={() => {
                      setMoveConflict(null);
                      setConfirmMove(false);
                      setMoveTarget(path);
                      setMoveError(null);
                      setMoving(false);
                      setMoveOpen(true);
                    }}
                  >
                    <MoveRight aria-hidden className="size-3" />
                    {t('editor.move.button')}
                  </button>
                  <button
                    type="button"
                    className="abs-btn abs-btn-ghost h-8 border-danger/40 text-[10.5px] text-danger"
                    disabled={offline}
                    onClick={() => setDeleteOpen(true)}
                  >
                    <Trash2 aria-hidden className="size-3" />
                    {t('editor.delete.button')}
                  </button>
                </>
              ) : null}
            </div>
          </div>
        </header>

        {candidate && backup.deferred ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-butter bg-butter/40 px-3 py-2 text-[10.5px] text-ink-soft">
            <span className="font-semibold text-ink">{t('editor.backup.banner', { time: candidateSavedAtLabel })}</span>
            <span className="text-muted">{t('editor.backup.bannerHint')}</span>
            <button
              type="button"
              className="abs-btn h-7 px-2.5 text-[10.5px]"
              onClick={async () => {
                if (!dirty) return handleRestoreBackup(candidate);
                setSaving(true);
                try {
                  if (await backup.checkpoint())
                    navigate(
                      `/edit?path=${encodeURIComponent(path)}&draft=1&session=${encodeURIComponent(sessionToken(candidate))}`,
                    );
                } finally {
                  setSaving(false);
                }
              }}
            >
              {t('editor.backup.restore')}
            </button>
            <button type="button" className="abs-btn abs-btn-ghost h-7 px-2.5 text-[10.5px]" onClick={handleDiscardBackup}>
              {t('editor.backup.discard')}
            </button>
          </div>
        ) : null}

        {sourceActive || previewActive || fields.length === 0 ? null : (
          <section ref={frontmatterSection} className="abs-paper relative p-3.5">
            <span className="abs-tape" aria-hidden />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted">frontmatter</span>
              <span className="font-mono text-[9px] text-muted">
                {isNew
                  ? t('editor.frontmatter.newFile')
                  : hasFrontmatter
                    ? t('editor.frontmatter.fieldsCount', { count: Object.keys(originalData).length })
                    : t('editor.frontmatter.none')}
                {extraFields.length ? ` · ${t('editor.frontmatter.unknownKept', { count: extraFields.length })}` : ''}
              </span>
            </div>

            {fmError ? (
              <div className="mt-2 space-y-2">
                <p className="flex items-start gap-1.5 text-[11px] text-danger">
                  <FileWarning aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  {t('editor.frontmatter.yamlError', { error: fmError })}
                </p>
                <textarea
                  className="abs-textarea min-h-[150px] font-mono text-[11px]"
                  value={rawInner}
                  onChange={(event) => {
                    setRawInner(event.target.value);
                    markDirty();
                  }}
                  aria-label={t('editor.frontmatter.rawAria')}
                />
                <p className="text-[10px] text-muted">{t('editor.frontmatter.yamlErrorHint')}</p>
              </div>
            ) : (
              <>
                <FrontmatterForm
                  fields={fields}
                  values={form}
                  errors={fieldErrors}
                  timezone={config.timezone}
                  onChange={updateField}
                />
                <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-[9px] text-muted">
                  <span>{t('editor.frontmatter.eolKept', { eol: meta.eol === '\r\n' ? 'CRLF' : 'LF' })}</span>
                  {hasUpdatedField ? <span>{updatedFieldHint}</span> : null}
                  {isNew ? <span className="text-sakura">{t('editor.frontmatter.firstSaveOnce')}</span> : null}
                </div>
              </>
            )}
          </section>
        )}

        <section className="abs-sheet min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft px-3 py-2">
            <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted">{sheetLabel}</span>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[9px] text-muted">
                {t('common.units.words', { count: words.toLocaleString(locale) })}
                {plainText ? null : (
                  <>
                    {' · '}
                    {t('editor.readingTime', { count: Math.max(1, Math.round(words / 300)) })}
                  </>
                )}
              </span>
              {plainText ? null : (
                <fieldset className="abs-seg" aria-label={t('editor.editorMode.label')}>
                  <legend className="sr-only">{t('editor.editorMode.label')}</legend>
                  <button
                    type="button"
                    aria-pressed={!previewActive && !sourceActive}
                    title={t('editor.editorMode.formTitle')}
                    onClick={() => {
                      setPreviewTab(false);
                      switchToForm();
                    }}
                  >
                    {t('editor.editorMode.form')}
                  </button>
                  <button
                    type="button"
                    aria-pressed={!previewActive && sourceActive}
                    title={t('editor.editorMode.sourceTitle')}
                    onClick={() => {
                      setPreviewTab(false);
                      switchToSource();
                    }}
                  >
                    {t('editor.editorMode.source')}
                  </button>
                  {tabbed ? (
                    <button type="button" aria-pressed={previewActive} onClick={() => setPreviewTab(true)}>
                      {t('editor.preview.tab')}
                    </button>
                  ) : null}
                </fieldset>
              )}
            </div>
          </div>
          {plainText ? (
            <p className="border-b border-line-soft bg-paper-2 px-3 py-1.5 text-[10px] leading-relaxed text-muted">
              {t('editor.plain.hint')}
            </p>
          ) : null}
          {sourceActive && sourceParsed.frontmatterError ? (
            <p className="flex items-start gap-1.5 border-b border-line-soft bg-butter/50 px-3 py-1.5 text-[10px] leading-relaxed text-warning">
              <FileWarning aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {t('editor.frontmatter.sourceYamlError', { error: sourceParsed.frontmatterError })}
            </p>
          ) : null}
          {tabbed ? preview : null}
          <div className="min-w-0 px-2" hidden={previewActive}>
            <CodeMirror
              readOnly={saving || draftSaving || moving}
              editable={!saving && !draftSaving && !moving}
              ref={editor}
              key={plainText ? 'plain' : editorMode}
              value={sourceActive ? sourceText : body}
              height="520px"
              theme={createEditorTheme(settings.editor.fontSize, resolvedTheme === 'night')}
              extensions={[
                ...(plainText ? plainTextEditorExtensions : markdownEditorExtensions),
                EditorView.contentAttributes.of({ 'aria-label': sheetLabel }),
              ]}
              basicSetup={{
                lineNumbers: settings.editor.showLineNumbers,
                foldGutter: false,
                highlightActiveLine: true,
                autocompletion: !plainText,
                bracketMatching: !plainText,
                closeBrackets: !plainText,
                syntaxHighlighting: false,
              }}
              onChange={(value) => {
                if (sourceActive) {
                  if (value === sourceText) return;
                  setSourceText(value);
                  markDirty();
                  return;
                }
                if (value === body) return;
                setBody(value);
                markDirty();
              }}
            />
          </div>
          <footer className="flex flex-wrap items-end justify-between gap-3 border-t border-line-soft px-3 py-2.5">
            <div className="min-w-0">
              <p className="truncate font-mono text-[9px] text-muted">{path}</p>
              <p className="mt-0.5 flex items-center gap-2 font-mono text-[9px] text-muted">
                {meta.mixed ? (
                  <span className="text-warning">
                    {t('editor.status.mixedEol', { eol: meta.eol === '\r\n' ? 'CRLF' : 'LF' })}
                  </span>
                ) : null}
                {!isDemo && !repo.canPush ? <span className="text-danger">{t('editor.status.readOnly')}</span> : null}
                {backupEnabled && dirty && backup.status !== 'idle' ? (
                  <span className={backup.status === 'failed' ? 'text-warning' : undefined}>{backupStatusLabel}</span>
                ) : null}
                {offline ? <span className="text-warning">{t('editor.offline')}</span> : null}
                {draftSavedAt ? (
                  <span className="text-muted">
                    {t('editor.draft.savedAt', {
                      time: formatInTimeZone(new Date(draftSavedAt), config.timezone).slice(11, 16),
                    })}
                  </span>
                ) : null}
              </p>
              {sourceActive ? (
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[9px] text-muted">
                  <span>{t('editor.frontmatter.eolKept', { eol: meta.eol === '\r\n' ? 'CRLF' : 'LF' })}</span>
                  {plainText ? null : (
                    <>
                      {sourceParsed.frontmatterError ? null : (
                        <span>
                          {sourceParsed.hasFrontmatter
                            ? t('editor.frontmatter.fieldsCount', { count: Object.keys(sourceParsed.data).length })
                            : t('editor.frontmatter.noFrontmatter')}
                        </span>
                      )}
                      {extraFields.length ? (
                        <span>{t('editor.frontmatter.unknownKept', { count: extraFields.length })}</span>
                      ) : null}
                      {missingRequired.length ? (
                        <span className="text-warning">
                          {t('editor.frontmatter.missingRequired', {
                            names: missingRequired.join(t('editor.frontmatter.listSeparator')),
                          })}
                        </span>
                      ) : null}
                      {settings.editor.updateUpdatedAt && hasUpdatedField ? (
                        <span>{t('editor.frontmatter.sourceNoUpdated')}</span>
                      ) : null}
                      {isNew ? <span className="text-sakura">{t('editor.frontmatter.firstSaveOnce')}</span> : null}
                    </>
                  )}
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              {isNew ? (
                <span className="text-[10px] font-bold text-sakura">{t('editor.status.uncommitted')}</span>
              ) : dirty ? (
                <span className="text-[10px] font-bold text-sakura">{t('editor.status.unsaved')}</span>
              ) : (
                <span className="text-[10px] text-muted">{t('editor.status.saved')}</span>
              )}
              <Popover.Root open={saveOpen} onOpenChange={setSaveOpen}>
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    ref={stamp}
                    aria-keyshortcuts="Control+S Meta+S"
                    className="abs-stamp"
                    data-stamping={stamping ? 'true' : 'false'}
                    onClick={(event) => {
                      if (!saveOpen) {
                        event.preventDefault();
                        handleSave();
                      }
                    }}
                    disabled={saving || draftSaving || !repo.canPush || offline}
                    title={offline ? t('editor.offline') : undefined}
                    aria-label={isNew ? t('editor.commit.createAria') : t('editor.commit.saveAria')}
                  >
                    {t('editor.commit.stampTop')}
                    <br />
                    {t('editor.commit.stampBottom')}
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    onOpenAutoFocus={(event) => {
                      if (!focusConfirm.current || !confirmButton.current) return;
                      focusConfirm.current = false;
                      event.preventDefault();
                      confirmButton.current.focus();
                    }}
                    side="top"
                    align="end"
                    sideOffset={10}
                    className="z-50 w-[340px] max-w-[calc(100vw-24px)] rounded-xl border-[1.5px] border-edge bg-paper p-3 shadow-pop outline-none"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-[13px] font-bold">{t('editor.commit.sectionTitle')}</span>
                      <Popover.Close className="abs-icon-btn size-6" aria-label={t('common.close')}>
                        <X aria-hidden className="size-3" />
                      </Popover.Close>
                    </div>
                    <textarea
                      disabled={saving}
                      className="abs-textarea mt-2 min-h-[64px] font-mono text-[10px]"
                      value={message}
                      onChange={(event) => {
                        setMessage(event.target.value);
                        setMessageEdited(true);
                      }}
                      aria-label={t('editor.commit.messageAria')}
                    />
                    <p className="mt-1.5 font-mono text-[9px] text-muted">
                      {t('editor.commit.summary', {
                        branch: repo.defaultBranch,
                        commits: isNew ? t('editor.commit.createCommits') : t('editor.commit.oneCommit'),
                        change: dirty ? t('editor.commit.dirty') : t('editor.commit.clean'),
                      })}
                      {sourceActive && !plainText ? t('editor.commit.sourceSuffix') : ''}
                    </p>
                    <button
                      type="button"
                      className="abs-btn abs-btn-primary mt-2.5 w-full text-[11px]"
                      ref={confirmButton}
                      onClick={() => void performSave()}
                      disabled={saving || offline}
                    >
                      <Check aria-hidden className="size-3.5" />
                      {saving
                        ? t('editor.commit.submitting')
                        : isNew
                          ? t('editor.commit.confirmCreate')
                          : t('editor.commit.confirmStamp')}
                    </button>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </div>
          </footer>
        </section>
      </div>

      {tabbed ? null : preview}

      <Dialog.Root open={conflictOpen} onOpenChange={setConflictOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-[var(--abs-overlay)] backdrop-blur-[2px]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100vh-24px)] w-[min(520px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border-[1.5px] border-edge bg-paper p-5 shadow-pop">
            <Dialog.Title className="font-display text-[20px] font-bold">{t('editor.conflict.title')}</Dialog.Title>
            <Dialog.Description className="mt-1 text-[11px] leading-relaxed text-muted">
              {t('editor.conflict.description')}
            </Dialog.Description>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                className="abs-btn text-[11px]"
                onClick={() => {
                  setConflictOpen(false);
                  setSaving(true);
                  void file
                    .refetch()
                    .then((result) => {
                      if (result.error) toast.error(mapError(result.error).message);
                    })
                    .finally(() => setSaving(false));
                }}
              >
                {t('editor.conflict.reload')}
              </button>
              <button
                type="button"
                className="abs-btn abs-btn-primary text-[11px]"
                disabled={offline || saving}
                onClick={() => void handleOverwrite()}
              >
                {t('editor.conflict.overwrite')}
              </button>
              <button type="button" className="abs-btn abs-btn-ghost text-[11px]" onClick={() => setConflictOpen(false)}>
                {t('common.cancel')}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={moveOpen}
        onOpenChange={(next) => {
          if (next) return;
          if (moving) return;
          closeMoveDialog();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-[var(--abs-overlay)] backdrop-blur-[2px]" />
          <Dialog.Content
            className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100vh-24px)] w-[min(560px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border-[1.5px] border-edge bg-paper p-5 shadow-pop"
            aria-busy={moving}
            onEscapeKeyDown={(event) => {
              if (moving) event.preventDefault();
            }}
            onPointerDownOutside={(event) => {
              if (moving) event.preventDefault();
            }}
          >
            <Dialog.Title className="font-display text-[20px] font-bold">
              {confirmMove ? t('editor.move.confirmTitle') : t('editor.move.title')}
            </Dialog.Title>
            <Dialog.Description className="mt-1 text-[11px] text-muted">{t('editor.move.description')}</Dialog.Description>
            <Field label={t('editor.move.targetLabel')} className="mt-4">
              <input
                className="abs-input font-mono text-[11px]"
                disabled={moving || confirmMove}
                value={moveTarget}
                onChange={(event) => {
                  setMoveConflict(null);
                  setMoveTarget(event.target.value);
                  setMoveError(null);
                }}
                ref={moveTargetInputRef}
              />
            </Field>
            {moveConflict && (
              <div
                role="alert"
                className="mt-3 space-y-2 rounded-xl border border-danger/40 p-3 text-[13px] leading-relaxed [overflow-wrap:anywhere]"
              >
                {moveConflict.sourceChanged && <p className="font-bold text-danger">{t('editor.move.sourceRisk')}</p>}
                {moveConflict.snapshot.target && <p className="font-bold text-danger">{t('editor.move.targetRisk')}</p>}
                <p>{t('editor.move.effects', { from: moveConflict.input.from, to: moveConflict.input.to })}</p>
              </div>
            )}
            {moveError && (
              <p className="mt-2 text-xs text-danger [overflow-wrap:anywhere]" role="alert">
                {moveError}
              </p>
            )}
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:justify-end">
              <button
                ref={moveCancel}
                type="button"
                className="abs-btn abs-btn-ghost min-h-11 shrink-0"
                onClick={closeMoveDialog}
                disabled={moving}
              >
                {t('common.cancel')}
              </button>
              <button
                key={confirmMove ? 'confirm' : moveConflict ? 'review' : 'move'}
                type="button"
                className={`abs-btn abs-btn-busy h-auto min-h-11 min-w-0 whitespace-normal py-2 ${moveConflict ? 'abs-btn-danger' : 'abs-btn-primary'}`}
                onClick={() => void handleMove()}
                disabled={moving || offline}
              >
                <span className="min-w-0 [overflow-wrap:anywhere]" aria-live="polite">
                  {moving ? t('editor.move.submitting') : confirmMove ? t('editor.move.confirm') : moveLabel}
                </span>
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <AlarmDialog.Root open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlarmDialog.Portal>
          <AlarmDialog.Overlay className="fixed inset-0 z-50 bg-[var(--abs-overlay)] backdrop-blur-[2px]" />
          <AlarmDialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100vh-24px)] w-[min(480px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border-[1.5px] border-edge bg-paper p-5 shadow-pop">
            <AlarmDialog.Title className="font-display text-[20px] font-bold text-danger">
              {t('editor.delete.title')}
            </AlarmDialog.Title>
            <AlarmDialog.Description className="mt-1 break-all font-mono text-[10px] leading-relaxed text-muted">
              {path}
            </AlarmDialog.Description>
            <p className="mt-3 text-[11px] text-ink-soft">{t('editor.delete.description', { branch: repo.defaultBranch })}</p>
            <div className="mt-4 flex justify-end gap-2">
              <AlarmDialog.Cancel className="abs-btn abs-btn-ghost text-[11px]">{t('common.cancel')}</AlarmDialog.Cancel>
              <AlarmDialog.Action
                className="abs-btn border-danger bg-danger text-[11px] text-[var(--abs-on-danger)]"
                disabled={offline}
                onClick={() => void handleDelete()}
              >
                {t('editor.delete.submit')}
              </AlarmDialog.Action>
            </div>
          </AlarmDialog.Content>
        </AlarmDialog.Portal>
      </AlarmDialog.Root>

      {candidate ? (
        <BackupDialog
          backup={candidate}
          candidates={backup.candidates}
          timezone={config.timezone}
          select={backup.select}
          open={!backup.deferred}
          allowDefer
          comparison={compare(candidate.savedAt)}
          remoteChanged={backupRemoteChanged(candidate, file.fromCache ? null : (file.data?.sha ?? null))}
          savedAtLabel={candidateSavedAtLabel}
          charCount={candidateCharCount}
          onRestore={() => handleRestoreBackup(candidate)}
          onDiscard={handleDiscardBackup}
          onDefer={handleDeferBackup}
        />
      ) : null}
    </div>
  );
}
