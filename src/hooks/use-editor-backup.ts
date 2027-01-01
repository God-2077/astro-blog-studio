import { useCallback, useEffect, useRef, useState } from 'react';
import { registerBackupFlush } from '@/lib/backup/flush';
import type { BackupRecord, BackupState } from '@/lib/backup/model';
import { type BackupWriteResult, removeBackupVersion, writeBackup } from '@/lib/backup/store';
import { type DraftBoxItem, loadBox, removeItem } from '@/lib/drafts/box';

export const BACKUP_DEBOUNCE_MS = 600;

export interface BackupSnapshot {
  path: string;
  isNew: boolean;
  baseSha: string;
  mode: 'form' | 'source';
  text: string;
  state: BackupState;
}

export type BackupStatus = 'idle' | 'pending' | 'saved' | 'failed';
export type BackupFailure = 'storage' | 'too-large' | null;

export interface EditorBackupController {
  candidate: DraftBoxItem | null;
  candidates: DraftBoxItem[];
  select: (row: DraftBoxItem) => void;
  sessionId: string;
  checkpoint: () => Promise<boolean>;

  deferred: boolean;
  checking: boolean;
  status: BackupStatus;
  savedAt: number | null;
  failure: BackupFailure;
  defer: () => void;
  discard: () => Promise<boolean>;
  acknowledgeRestored: () => void;
  markSaved: () => Promise<void>;
}

export interface UseEditorBackupOptions {
  enabled: boolean;
  repoKey: string;
  path: string | null;
  isNew: boolean;
  /** The remote file (or the live new-post draft) is available to compare against. */
  ready: boolean;
  /** A live new-post draft already holds this content; no recovery prompt is needed. */
  skipPrompt: boolean;
  /** Built by the editor only while there are unsaved changes. */
  snapshot: BackupSnapshot | null;
  debounceMs?: number;
  unmodifiedRestore?: boolean;
}

function toRecord(snapshot: BackupSnapshot, repoKey: string): BackupRecord {
  return {
    version: 1,
    repoKey,
    path: snapshot.path,
    isNew: snapshot.isNew,
    baseSha: snapshot.baseSha,
    mode: snapshot.mode,
    savedAt: Date.now(),
    size: snapshot.text.length,
    text: snapshot.text,
    state: snapshot.state,
  };
}

/**
 * Keeps a local recovery copy of the current unsaved editor state, checks for a
 * previous copy when the editor opens, and exposes the restore prompt state.
 *
 * The editor session is keyed by file path, so this hook is mounted once per
 * entry: the entry check runs once, and the unmount cleanup flushes the latest
 * snapshot before the next file replaces the editor.
 */
export function useEditorBackup(options: UseEditorBackupOptions): EditorBackupController {
  const { enabled, repoKey, path, isNew, ready, skipPrompt, snapshot } = options;
  const autosave = enabled && !options.unmodifiedRestore;
  const debounceMs = options.debounceMs ?? BACKUP_DEBOUNCE_MS;

  const [sessionId] = useState(() => crypto.randomUUID());
  const [candidates, setCandidates] = useState<DraftBoxItem[]>([]);
  const [candidate, setCandidate] = useState<DraftBoxItem | null>(null);
  const restored = useRef<DraftBoxItem | null>(null);
  const submitted = useRef<BackupRecord | null>(null);
  const lastSnapshot = useRef<BackupSnapshot | null>(null);
  const latest = useRef<BackupRecord | null>(null);
  const queue = useRef<Promise<BackupWriteResult | null>>(Promise.resolve(null));
  // 串行化加密和落盘，避免较慢的旧输入在新输入或清理之后写回。
  const persist = useCallback(
    (value: BackupSnapshot | null) => {
      if (!value) return Promise.resolve(null);
      if (lastSnapshot.current === value) return queue.current;
      lastSnapshot.current = value;
      const record = { ...toRecord(value, repoKey), sessionId };
      latest.current = record;
      queue.current = queue.current.then(() => writeBackup(record)).catch(() => 'failed' as const);
      void queue.current.then((result) => {
        if (result !== 'saved' && latest.current === record) lastSnapshot.current = null;
      });
      return queue.current;
    },
    [repoKey, sessionId],
  );
  const [deferred, setDeferred] = useState(false);
  const [checking, setChecking] = useState(enabled);
  const [status, setStatus] = useState<BackupStatus>('idle');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [failure, setFailure] = useState<BackupFailure>(null);

  const snapshotRef = useRef<BackupSnapshot | null>(snapshot);
  const blockedRef = useRef(false);
  const suppressRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  useEffect(() => {
    blockedRef.current = Boolean(candidate) && !deferred;
  }, [candidate, deferred]);

  // A fresh, non-null snapshot is a new edit session; allow writes again after
  // a save (which suppresses the unload flush).
  useEffect(() => {
    if (snapshot) suppressRef.current = false;
  }, [snapshot]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Entry check: once per mounted file session.
  useEffect(() => {
    if (!enabled || !path || !ready || skipPrompt) {
      setChecking(false);
      return;
    }
    let cancelled = false;
    setChecking(true);
    void loadBox(repoKey, true, path).then((items) => {
      if (cancelled) return;
      const rows = items.filter((row) => row.path === path && row.isNew === isNew);
      if (!snapshotRef.current) {
        setCandidates(rows);
        setCandidate(rows[0] ?? null);
      }
      setChecking(false);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, repoKey, path, isNew, ready, skipPrompt]);

  // 暂停到用户选择稍后或恢复，之后写入独立会话。

  useEffect(() => {
    if (!autosave || !path || !snapshot || (candidate && !deferred) || suppressRef.current) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (!snapshot) {
        setStatus('idle');
        setSavedAt(null);
        setFailure(null);
      }
      return;
    }

    setStatus('pending');
    setFailure(null);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      if (!mountedRef.current || suppressRef.current) return;
      const writing = persist(snapshot);
      const record = latest.current;
      void writing.then((result) => {
        if (
          !mountedRef.current ||
          !record ||
          latest.current !== record ||
          snapshotRef.current !== snapshot ||
          suppressRef.current
        )
          return;
        if (result === 'saved') {
          setStatus('saved');
          setSavedAt(record.savedAt);
          setFailure(null);
        } else if (result === 'locked') {
          // The vault locked before this write: keep no plaintext fallback and
          // stay quiet (the lock flow already flushed what it could).
          setStatus('idle');
          setSavedAt(null);
          setFailure(null);
        } else {
          setStatus('failed');
          setFailure(result === 'too-large' ? 'too-large' : 'storage');
        }
      });
    }, debounceMs);

    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [autosave, path, snapshot, persist, candidate, deferred, debounceMs]);

  const flushNow = useCallback(async (): Promise<void> => {
    if (!autosave || !path || suppressRef.current || blockedRef.current) return;
    await persist(snapshotRef.current);
  }, [autosave, path, persist]);

  // Locking calls this before the vault key is cleared, so the latest draft is
  // still stored as an encrypted backup.
  useEffect(() => {
    registerBackupFlush(flushNow);
    return () => registerBackupFlush(null);
  }, [flushNow]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') void flushNow();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [flushNow]);

  // Unmount-only flush: the session key changes when the user opens another file.
  useEffect(() => {
    return () => {
      if (!autosave || !path) return;
      if (suppressRef.current || blockedRef.current) return;
      void persist(snapshotRef.current);
    };
  }, [autosave, path, persist]);

  const defer = useCallback(() => {
    setDeferred(true);
  }, []);

  const acknowledgeRestored = useCallback(() => {
    restored.current = candidate;
    setSavedAt(candidate?.savedAt ?? null);
    setCandidate(null);
    setDeferred(false);
  }, [candidate]);

  const discard = async () => {
    if (!candidate || !(await removeItem(candidate).catch(() => false))) return false;
    const remaining = candidates.filter((row) => row !== candidate);
    setCandidates(remaining);
    setCandidate(remaining[0] ?? null);
    if (!remaining.length) setDeferred(false);
    return true;
  };

  const checkpoint = async () => {
    if (!enabled || !snapshot) return true;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    // 即使之前已自动保存，也重新确认本次要提交的版本，防止另一页面刚清理了缓存。
    lastSnapshot.current = null;
    const writing = persist(snapshot);
    submitted.current = latest.current;
    const ok = (await writing) === 'saved';
    if (!ok) {
      setStatus('failed');
      setFailure('storage');
    } else {
      setStatus('saved');
      setSavedAt(latest.current?.savedAt ?? null);
    }
    return ok;
  };

  const markSaved = async () => {
    const record = submitted.current;
    submitted.current = null;
    if (record !== latest.current || (snapshotRef.current && snapshotRef.current !== lastSnapshot.current)) return;
    suppressRef.current = true;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    setStatus('idle');
    setSavedAt(null);
    setFailure(null);
    await queue.current;
    if (latest.current !== record) return;
    latest.current = null;
    lastSnapshot.current = null;
    if (record) await removeBackupVersion(record).catch(() => false);
    if (restored.current) await removeItem(restored.current).catch(() => false);
    restored.current = null;
  };

  return {
    candidate,
    candidates,
    select: setCandidate,
    sessionId,
    checkpoint,
    deferred,
    checking,
    status,
    savedAt,
    failure,
    defer,
    discard,
    acknowledgeRestored,
    markSaved,
  };
}
