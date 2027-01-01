import type { ContentStorage, ContentWriteResult } from '@/lib/content/storage';
import type { FileContent } from '@/lib/github/types';
import { createLimiter } from '@/lib/utils/limiter';
import { diffContent } from './diff';
import {
  CONTENT_CACHE_VERSION,
  CONTENT_CHUNK_SIZE,
  CONTENT_MAX_FILES,
  type ContentFile,
  type ContentMeta,
  type ContentMetaFile,
  type ContentSnapshot,
  type ContentTarget,
  MAX_CONTENT_FILE_CHARS,
  metaFileOf,
} from './model';

export type SyncMode = 'full' | 'delta';

export interface SyncProgress {
  phase: 'load' | 'fetch';
  done: number;
  total: number;
}

export interface SyncCounts {
  added: number;
  modified: number;
  deleted: number;
}

export interface SyncInput {
  storage: ContentStorage;
  repoKey: string;
  signature: string;
  targets: readonly ContentTarget[];
  treeSha: string;
  truncated: boolean;
  forceFull: boolean;
  readFiles: (paths: string[]) => Promise<FileContent[]>;
  concurrency: number;
  onProgress?: (progress: SyncProgress, mode: SyncMode) => void;
  onLoaded?: (snapshot: ContentSnapshot | null) => void;
  onFiles?: (files: ContentFile[], mode: SyncMode) => void;
  onDeleted?: (paths: string[]) => void;
  isCancelled?: () => boolean;
}

export interface SyncResult {
  ok: boolean;
  mode: SyncMode | 'unchanged';
  counts: SyncCounts;
  unchanged: number;
  skipped: number;
  failedBatches: number;
  /** `none` when nothing had to be written (unchanged tree). */
  persisted: ContentWriteResult | 'none';
  meta: ContentMeta | null;
}

function chunkTargets(targets: readonly ContentTarget[]): ContentTarget[][] {
  const chunks: ContentTarget[][] = [];
  for (let index = 0; index < targets.length; index += CONTENT_CHUNK_SIZE) {
    chunks.push(targets.slice(index, index + CONTENT_CHUNK_SIZE));
  }
  return chunks;
}

function buildMeta(files: Iterable<ContentMetaFile>, input: SyncInput): ContentMeta {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  return {
    version: CONTENT_CACHE_VERSION,
    repoKey: input.repoKey,
    signature: input.signature,
    treeSha: input.treeSha,
    savedAt: Date.now(),
    files: sorted.slice(0, CONTENT_MAX_FILES),
  };
}

/**
 * Reconcile the local encrypted cache with the HEAD tree.
 *
 * The only network work is reading added/modified blobs (20 per GraphQL batch);
 * an untouched tree returns after the cache load without a single content
 * request. Batch failures are tolerated: whatever was read is kept and
 * persisted, failed `modified` paths keep their old sha so the next run retries
 * them, failed `added` paths are simply absent from the new meta.
 */
export async function syncContent(input: SyncInput): Promise<SyncResult> {
  const cancelled = (): boolean => Boolean(input.isCancelled?.());
  const result: SyncResult = {
    ok: false,
    mode: 'unchanged',
    counts: { added: 0, modified: 0, deleted: 0 },
    unchanged: 0,
    skipped: 0,
    failedBatches: 0,
    persisted: 'none',
    meta: null,
  };

  if (input.forceFull) await input.storage.clear();

  const hint: SyncMode = input.forceFull ? 'full' : 'delta';
  input.onProgress?.({ phase: 'load', done: 0, total: 0 }, hint);
  let snapshot = await input.storage.load((done, total) => input.onProgress?.({ phase: 'load', done, total }, hint));
  let mode: SyncMode = snapshot ? 'delta' : 'full';
  result.mode = mode;
  if (cancelled()) return result;
  input.onLoaded?.(snapshot);

  if (snapshot && snapshot.meta.signature !== input.signature) {
    await input.storage.clear();
    snapshot = null;
    mode = 'full';
    result.mode = mode;
    input.onLoaded?.(null);
    if (cancelled()) return result;
  }

  // 部分读取失败时也会记录本次 treeSha，必须核对实际解密的文件。
  const base = new Map<string, string>();
  if (snapshot) {
    for (const file of snapshot.files.values()) base.set(file.path, file.sha);
  }
  const delta = diffContent(base, input.targets);
  if (
    snapshot &&
    !input.forceFull &&
    snapshot.meta.treeSha === input.treeSha &&
    snapshot.meta.files.length === input.targets.length &&
    snapshot.files.size === snapshot.meta.files.length &&
    delta.unchanged === input.targets.length &&
    delta.deleted.length === 0 &&
    snapshot.meta.files.every((file) => base.get(file.path) === file.sha)
  ) {
    result.ok = true;
    result.mode = 'unchanged';
    result.meta = snapshot.meta;
    result.unchanged = input.targets.length;
    return result;
  }

  result.unchanged = delta.unchanged;

  if (mode === 'delta' && !input.truncated && delta.deleted.length > 0) {
    await input.storage.removeFiles(delta.deleted);
    result.counts.deleted = delta.deleted.length;
    input.onDeleted?.(delta.deleted);
    if (cancelled()) return result;
  }

  const toFetch: ContentTarget[] = mode === 'full' ? [...input.targets] : [...delta.added, ...delta.modified];
  const groups = chunkTargets(toFetch);
  const fetched = new Map<string, ContentFile>();
  const limit = createLimiter(input.concurrency);
  let done = 0;
  let skipped = 0;
  let failedBatches = 0;
  let savedAny = false;
  let failedAny = false;
  let locked = false;
  const noteWrite = (next: ContentWriteResult): void => {
    if (next === 'saved') savedAny = true;
    else if (next === 'failed') failedAny = true;
    else locked = true;
  };

  input.onProgress?.({ phase: 'fetch', done: 0, total: toFetch.length }, mode);

  await Promise.all(
    groups.map((group) =>
      limit(async () => {
        if (cancelled()) return;
        let files: FileContent[];
        try {
          files = await input.readFiles(group.map((target) => target.path));
        } catch {
          failedBatches += 1;
          done += group.length;
          input.onProgress?.({ phase: 'fetch', done, total: toFetch.length }, mode);
          return;
        }

        const wanted = new Map(group.map((target) => [target.path, target.sha]));
        const accepted: ContentFile[] = [];
        for (const file of files) {
          if (!file.sha || wanted.get(file.path) !== file.sha) continue;
          if (typeof file.text !== 'string' || file.text.length > MAX_CONTENT_FILE_CHARS) continue;
          if ((file.text === '') !== (file.size === 0)) continue;
          wanted.delete(file.path);
          accepted.push({ path: file.path, sha: file.sha, text: file.text, size: file.text.length });
        }
        skipped += group.length - accepted.length;

        if (accepted.length > 0) {
          const saved = await input.storage.saveFiles(accepted);
          noteWrite(saved);
          if (saved === 'saved')
            for (const file of accepted) {
              fetched.set(file.path, file);
              if (base.has(file.path)) result.counts.modified++;
              else result.counts.added++;
            }
          input.onFiles?.(accepted, mode);
        }
        done += group.length;
        input.onProgress?.({ phase: 'fetch', done, total: toFetch.length }, mode);
      }),
    ),
  );

  result.skipped = skipped;
  result.failedBatches = failedBatches;

  if (cancelled()) {
    result.persisted = locked ? 'locked' : failedAny ? 'failed' : savedAny ? 'saved' : 'none';
    return result;
  }

  // Keep unchanged cache entries (and, for a truncated tree, entries we could
  // not see in this listing) so the next diff still has their blob shas. The
  // decrypted record wins over meta because it is what the file row is bound to;
  // a failed fetch after a failed previous write must not persist a stale sha.
  const targetPaths = new Set(input.targets.map((target) => target.path));
  const nextFiles = new Map<string, ContentMetaFile>();
  if (mode === 'delta' && snapshot) {
    for (const cached of snapshot.files.values()) {
      if (!targetPaths.has(cached.path) && !input.truncated) continue;
      nextFiles.set(cached.path, metaFileOf(cached));
    }
  }
  for (const file of fetched.values()) nextFiles.set(file.path, metaFileOf(file));

  const meta = buildMeta(nextFiles.values(), input);
  const metaResult = await input.storage.saveMeta(meta);
  noteWrite(metaResult);
  result.meta = metaResult === 'saved' ? meta : null;
  if (metaResult !== 'saved') result.counts = { added: 0, modified: 0, deleted: 0 };
  result.persisted = locked ? 'locked' : failedAny ? 'failed' : savedAny ? 'saved' : 'none';
  result.ok = !locked && !failedAny && skipped === 0 && failedBatches === 0;
  return result;
}
