import { create } from 'zustand';
import { listBackups } from '@/lib/backup/store';
import { type DraftBoxItem, draftKey, mergeDraftBox, removeItem } from '@/lib/drafts/box';
import type { DraftRecord } from '@/lib/drafts/model';
import { listDrafts } from '@/lib/drafts/store';
import { t } from '@/lib/i18n';

export type DraftsStatus = 'idle' | 'loading' | 'ready' | 'error';

interface DraftsState {
  repoKey: string | null;
  status: DraftsStatus;
  items: DraftBoxItem[];
  error: string | null;
  /** Read explicit drafts plus autosave backups for one repository/branch. */
  load: (repoKey: string) => Promise<void>;
  remove: (item: DraftBoxItem) => Promise<void>;
  /** Reflect a draft saved by the editor without re-reading IndexedDB. */
  remember: (draft: DraftRecord) => void;
  reset: () => void;
}

let epoch = 0;

function sortItems(items: DraftBoxItem[]): DraftBoxItem[] {
  return [...items].sort((a, b) => b.savedAt - a.savedAt);
}

export const useDrafts = create<DraftsState>()((set) => ({
  repoKey: null,
  status: 'idle',
  items: [],
  error: null,

  load: async (repoKey) => {
    epoch += 1;
    const run = epoch;
    set({ repoKey, status: 'loading', error: null });
    try {
      const [drafts, backups] = await Promise.all([listDrafts(repoKey), listBackups(repoKey)]);
      if (epoch !== run) return;
      set({ items: mergeDraftBox(repoKey, drafts, backups), status: 'ready' });
    } catch {
      if (epoch !== run) return;
      set({ status: 'error', error: t('errors.drafts.loadFailed') });
    }
  },

  remove: async (item) => {
    if (!(await removeItem(item))) throw new Error(t('dashboard.drafts.removeFailedDescription'));
    set((state) => ({ items: state.items.filter((row) => row !== item) }));
  },

  remember: (draft) => {
    set((state) => {
      if (state.repoKey && state.repoKey !== draft.repoKey) return state;
      const others = state.items.filter(
        (record) => !(record.repoKey === draft.repoKey && draftKey(record) === draftKey(draft)),
      );
      return {
        repoKey: state.repoKey ?? draft.repoKey,
        status: 'ready',
        error: null,
        items: sortItems([...others, { ...draft, explicit: draft, origin: 'draft' }]),
      };
    });
  },

  reset: () => {
    epoch += 1;
    set({ repoKey: null, status: 'idle', items: [], error: null });
  },
}));
