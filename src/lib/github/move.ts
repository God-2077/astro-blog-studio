import { AppError } from '@/lib/github/errors';
import type { FileMoveInput } from '@/lib/github/types';
import { t } from '@/lib/i18n';

interface MoveSnapshot {
  head: string;
  tree: string;
  source: string;
  target: string | null;
}

/** 只允许重试用户刚查看的那一份移动请求。 */
export class MoveConflict extends AppError {
  readonly input: Readonly<FileMoveInput>;
  readonly snapshot: Readonly<MoveSnapshot>;
  readonly sourceChanged: boolean;

  constructor(
    input: FileMoveInput,
    snapshot: MoveSnapshot,
    readonly refreshed: boolean,
  ) {
    super('CONFLICT', { detail: t(snapshot.target ? 'errors.fixture.targetExists' : 'errors.live.remoteChangedMove') });
    this.input = Object.freeze({ ...input });
    this.snapshot = Object.freeze({ ...snapshot });
    this.sourceChanged = input.sha !== snapshot.source;
  }
}

export function staleMove(): AppError {
  return new AppError('CONFLICT', { detail: t('editor.move.changedAgain') });
}

export function verifyMove(input: FileMoveInput, current: MoveSnapshot, confirmed?: MoveConflict): void {
  if (
    !input.sha ||
    !current.head ||
    !current.tree ||
    !current.source ||
    input.from === input.to ||
    [input.from, input.to].some((path) => path.split('/').some((part) => !part || part === '.' || part === '..'))
  ) {
    throw new AppError('CONFLICT', { detail: t('editor.move.unsafe') });
  }
  const conflict = current.source !== input.sha || current.target !== null;
  if (confirmed) {
    const { input: old, snapshot } = confirmed;
    if (
      old.branch !== input.branch ||
      old.from !== input.from ||
      old.to !== input.to ||
      old.sha !== input.sha ||
      old.text !== input.text ||
      old.message !== input.message
    )
      throw staleMove();
    if (
      snapshot.head === current.head &&
      snapshot.tree === current.tree &&
      snapshot.source === current.source &&
      snapshot.target === current.target &&
      conflict
    )
      return;
    if (!conflict) throw staleMove();
  }
  if (conflict) throw new MoveConflict(input, current, Boolean(confirmed));
}
