import type { BackupRecord } from '@/lib/backup/model';
import { listBackups, removeBackupVersion } from '@/lib/backup/store';
import { normalizeRepoPath } from '@/lib/paths/paths';
import { type DraftRecord, draftFromBackup } from './model';
import { listDrafts, removeDraftVersion } from './store';

// 只合并同一编辑会话的两种副本。保留原始对象以便按版本删除。
export interface DraftBoxItem extends DraftRecord {
  origin: 'draft' | 'backup';
  explicit?: DraftRecord;
  automatic?: BackupRecord;
}

// 旧版的两类记录没有会话信息，分别保留，避免把不同内容当作同一份清理。
export function sessionToken(row: BackupRecord) {
  return (
    row.sessionId ?? (('origin' in row && row.origin === 'backup') || !('title' in row) ? 'legacy:backup' : 'legacy:draft')
  );
}

export function draftKey(row: BackupRecord) {
  return JSON.stringify([normalizeRepoPath(row.path), sessionToken(row), row.isNew]);
}

export function draftPreview(row: BackupRecord) {
  return (row.mode === 'source' ? row.state.sourceText : row.state.body).trim().slice(0, 120) || row.text.slice(0, 120);
}

export function mergeDraftBox(repoKey: string, drafts: DraftRecord[], backups: BackupRecord[]): DraftBoxItem[] {
  const items = new Map<string, DraftBoxItem>();
  for (const draft of drafts) {
    if (draft.repoKey !== repoKey) continue;
    items.set(draftKey(draft), { ...draft, origin: 'draft', explicit: draft });
  }
  for (const backup of backups) {
    if (backup.repoKey !== repoKey) continue;
    const key = draftKey(backup);
    const current = items.get(key);
    if (current && current.savedAt >= backup.savedAt) {
      current.automatic = backup;
      continue;
    }
    items.set(key, { ...draftFromBackup(backup), origin: 'backup', automatic: backup, explicit: current?.explicit });
  }
  return [...items.values()].sort((a, b) => b.savedAt - a.savedAt);
}

export async function loadBox(repoKey: string, includeBackups = true, path?: string) {
  const [drafts, backups] = await Promise.all([listDrafts(repoKey, path), includeBackups ? listBackups(repoKey, path) : []]);
  return mergeDraftBox(repoKey, drafts, backups);
}

export async function removeItem(row: DraftBoxItem) {
  const results = await Promise.all([
    row.automatic ? removeBackupVersion(row.automatic) : true,
    row.explicit ? removeDraftVersion(row.explicit) : true,
  ]);
  return results.every(Boolean);
}
