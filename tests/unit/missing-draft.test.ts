import { expect, it } from 'vitest';
import { draftFromText, draftToBackup, recoverMissingDraft } from '@/lib/drafts/model';

it.each(['manual', 'auto'])('restores missing file from newest %s copy without mutating the original', (kind) => {
  const draft = draftFromText({
    repoKey: 'demo:x/y@main',
    path: 'a.md',
    text: 'manual',
    fields: [],
    baseSha: 'old',
    savedAt: 2,
  });
  const backup = {
    ...draftToBackup(draft),
    mode: 'source' as const,
    text: 'auto',
    state: { ...draft.state, sourceText: 'auto' },
    savedAt: kind === 'auto' ? 3 : 1,
  };
  expect(recoverMissingDraft(draft, backup)).toMatchObject({
    isNew: true,
    baseSha: '',
    text: kind,
    mode: kind === 'auto' ? 'source' : 'form',
    state: kind === 'auto' ? backup.state : draft.state,
  });
  expect(draft.baseSha).toBe('old');
});
