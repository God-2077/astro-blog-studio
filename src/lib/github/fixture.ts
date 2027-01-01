import { demoRepo, demoSeed } from '@/lib/demo/fixtures';
import { AppError } from '@/lib/github/errors';
import { type MoveConflict, verifyMove } from '@/lib/github/move';
import type {
  CommitResult,
  FileContent,
  FileDeleteInput,
  FileMoveInput,
  FileWriteInput,
  GitHubGateway,
  RepoInfo,
  TreeEntry,
  TreeResult,
} from '@/lib/github/types';
import { t } from '@/lib/i18n';

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function shaFor(text: string): string {
  return `demo-${fnv1a(text)}-${text.length.toString(16)}`;
}

function commitSha(counter: number): string {
  return `demo-commit-${counter.toString(16)}`;
}

export class FixtureGateway implements GitHubGateway {
  private readonly files = new Map<string, { text: string; sha: string; modifiedAt: number }>();
  private commits = 0;
  private readonly repoInfo: RepoInfo;

  constructor(seed: Record<string, string> = demoSeed, repo: RepoInfo = demoRepo) {
    for (const [path, text] of Object.entries(seed)) {
      this.files.set(path, { text, sha: shaFor(text), modifiedAt: Date.now() });
    }
    this.repoInfo = repo;
  }

  async getRepo(): Promise<RepoInfo> {
    return this.repoInfo;
  }

  async getTree(): Promise<TreeResult> {
    const entries: TreeEntry[] = [...this.files.entries()].map(([path, file]) => ({
      path,
      sha: file.sha,
      size: new Blob([file.text]).size,
    }));
    // Content-derived so a demo write changes the tree sha and the dashboard
    // re-indexes instead of serving the previous summaries.
    const signature = entries.map((entry) => `${entry.path}:${entry.sha}`).join('\n');
    return { entries, truncated: false, sha: `demo-tree-${fnv1a(signature)}` };
  }

  async lastModified(path: string): Promise<number | null> {
    return this.files.get(path)?.modifiedAt ?? null;
  }

  async readFile(path: string): Promise<FileContent> {
    const file = this.files.get(path);
    if (!file) throw new AppError('NOT_FOUND', { detail: path });
    return { path, text: file.text, sha: file.sha, size: new Blob([file.text]).size };
  }

  async readFiles(paths: string[]): Promise<FileContent[]> {
    const files: FileContent[] = [];
    for (const path of paths) {
      const file = this.files.get(path);
      if (!file) continue;
      files.push({ path, text: file.text, sha: file.sha, size: new Blob([file.text]).size });
    }
    return files;
  }

  async readBlob(): Promise<Uint8Array> {
    throw new AppError('UNSUPPORTED', { message: t('errors.fixture.noBinary') });
  }

  private commit(message: string): CommitResult {
    this.commits += 1;
    return { sha: commitSha(this.commits), message };
  }

  async writeFile(input: FileWriteInput): Promise<CommitResult> {
    const existing = this.files.get(input.path);
    if (input.sha && existing && existing.sha !== input.sha) {
      throw new AppError('CONFLICT', { detail: t('errors.fixture.remoteChanged') });
    }
    if (!input.sha && existing) {
      throw new AppError('CONFLICT', { detail: t('errors.fixture.duplicateName') });
    }
    this.files.set(input.path, { text: input.text, sha: shaFor(input.text), modifiedAt: Date.now() });
    return { ...this.commit(input.message), contentSha: shaFor(input.text) };
  }

  async deleteFile(input: FileDeleteInput): Promise<CommitResult> {
    const existing = this.files.get(input.path);
    if (!existing) throw new AppError('NOT_FOUND', { detail: input.path });
    if (existing.sha !== input.sha) throw new AppError('CONFLICT');
    this.files.delete(input.path);
    return this.commit(input.message);
  }

  async moveFile(input: FileMoveInput, confirmed?: MoveConflict): Promise<CommitResult> {
    const existing = this.files.get(input.from);
    if (!existing) throw new AppError('NOT_FOUND', { detail: input.from });
    const head = commitSha(this.commits);
    if ([...this.files.keys()].some((path) => path.startsWith(`${input.to}/`) || input.to.startsWith(`${path}/`)))
      throw new AppError('CONFLICT', { detail: t('editor.move.unsafe') });
    verifyMove(input, { head, tree: head, source: existing.sha, target: this.files.get(input.to)?.sha ?? null }, confirmed);
    this.files.delete(input.from);
    this.files.set(input.to, { text: input.text, sha: shaFor(input.text), modifiedAt: Date.now() });
    return this.commit(input.message);
  }
}
