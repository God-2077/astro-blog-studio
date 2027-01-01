import { Octokit } from '@octokit/rest';
import { AppError, mapError } from '@/lib/github/errors';
import { type MoveConflict, staleMove, verifyMove } from '@/lib/github/move';
import type {
  CommitResult,
  FileContent,
  FileDeleteInput,
  FileMoveInput,
  FileWriteInput,
  GitHubGateway,
  RateLimitInfo,
  RepoInfo,
  TreeEntry,
  TreeResult,
} from '@/lib/github/types';
import { t } from '@/lib/i18n';
import { base64ToBytes, bytesToBase64, encodeUtf8 } from '@/lib/utils/encoding';
import { MAX_FILE_BYTES } from './size';

interface LiveGatewayOptions {
  token: string;
  owner: string;
  name: string;
  branch: string;
  onRateLimit?: (info: RateLimitInfo) => void;
  fetchImpl?: typeof fetch;
}

const API_VERSION = '2022-11-28';
const GRAPHQL_URL = 'https://api.github.com/graphql';
const GRAPHQL_BATCH_SIZE = 20;
/** Keep the Contents fallback from firing one burst per indexed batch. */
const REST_FALLBACK_CONCURRENCY = 4;
// 禁用解码器自动剥离 BOM 的行为，交给文档模型记录并在保存时还原。
const fileDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });

/**
 * GitHub answers API requests with `Cache-Control: private, max-age=60`
 * (`public` when unauthenticated), so a browser fetch with the default cache
 * mode can return a tree or blob that is up to a minute old. Refetching right
 * after a commit could then still observe the pre-commit tree, making the
 * dashboard report "已是最新" and the editor reopen stale content. Octokit
 * issues plain browser fetches, so force every request through the network.
 */
function withNoStore(baseFetch: typeof fetch): typeof fetch {
  return (input, init) => baseFetch(input, { ...init, cache: 'no-store' });
}

interface GraphqlBlob {
  oid: string;
  byteSize: number;
  isBinary: boolean | null;
  isTruncated: boolean;
  text: string | null;
}

interface GraphqlPayload {
  data?: {
    repository?: Record<string, GraphqlBlob | null> | null;
  } | null;
  errors?: Array<{ message?: string }>;
}

export class LiveGateway implements GitHubGateway {
  private readonly octokit: Octokit;
  private readonly owner: string;
  private readonly name: string;
  private readonly branch: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onRateLimit?: (info: RateLimitInfo) => void;
  private graphqlDisabled = false;

  constructor(options: LiveGatewayOptions) {
    this.owner = options.owner;
    this.name = options.name;
    this.branch = options.branch;
    this.token = options.token;
    // Browser `fetch` is a Window method: calling it with the gateway as `this`
    // throws "Illegal invocation", which would silently force the REST fallback.
    this.fetchImpl = withNoStore(options.fetchImpl ?? fetch.bind(globalThis));
    this.onRateLimit = options.onRateLimit;
    this.octokit = new Octokit({
      auth: options.token,
      request: { fetch: this.fetchImpl },
      log: {
        debug: () => {},
        info: () => {},
        warn: (message: string) => {
          if (import.meta.env.DEV) console.warn('[studio]', message);
        },
        error: () => {},
      },
      headers: {
        'X-GitHub-Api-Version': API_VERSION,
      },
    });

    this.octokit.hook.after('request', (response) => {
      this.reportRate(response.headers as Record<string, string | undefined>);
    });
  }

  private reportRate(headers: Record<string, string | undefined> | Headers): void {
    const read = (name: string): string | null => (headers instanceof Headers ? headers.get(name) : (headers[name] ?? null));
    const limit = Number(read('x-ratelimit-limit'));
    const remaining = Number(read('x-ratelimit-remaining'));
    const reset = Number(read('x-ratelimit-reset'));
    if (Number.isFinite(limit) && Number.isFinite(remaining)) {
      this.onRateLimit?.({
        limit,
        remaining,
        resetAt: Number.isFinite(reset) ? reset * 1000 : Date.now() + 60_000,
      });
    }
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      throw mapError(error);
    }
  }

  async getRepo(): Promise<RepoInfo> {
    return this.call(async () => {
      const { data } = await this.octokit.repos.get({ owner: this.owner, repo: this.name });
      return {
        owner: this.owner,
        name: this.name,
        defaultBranch: data.default_branch,
        private: data.private,
        canPush: data.permissions?.push ?? true,
        htmlUrl: data.html_url,
      };
    });
  }

  async getTree(signal?: AbortSignal): Promise<TreeResult> {
    return this.call(async () => {
      const { data } = await this.octokit.git.getTree({
        owner: this.owner,
        repo: this.name,
        tree_sha: this.branch,
        recursive: '1',
        request: { signal },
      });
      const entries: TreeEntry[] = data.tree
        .filter((item) => item.type === 'blob' && item.path && item.sha)
        .map((item) => ({ path: item.path as string, sha: item.sha as string, size: item.size }));
      return { entries, truncated: data.truncated, sha: data.sha };
    });
  }

  async lastModified(path: string): Promise<number | null> {
    return this.call(async () => {
      const { data } = await this.octokit.repos.listCommits({
        owner: this.owner,
        repo: this.name,
        sha: this.branch,
        path,
        per_page: 1,
      });
      const date = data[0]?.commit.committer?.date;
      const time = date ? Date.parse(date) : NaN;
      return Number.isFinite(time) ? time : null;
    });
  }

  async readFile(path: string, signal?: AbortSignal): Promise<FileContent> {
    return this.call(async () => {
      const { data } = await this.octokit.repos.getContent({
        owner: this.owner,
        repo: this.name,
        path,
        ref: this.branch,
        request: { signal },
      });
      if (Array.isArray(data) || data.type !== 'file') {
        throw new AppError('NOT_FOUND', { detail: path });
      }
      if (data.size > MAX_FILE_BYTES) {
        throw new AppError('UNSUPPORTED', { message: t('errors.live.fileTooLarge', { count: MAX_FILE_BYTES }) });
      }
      // Contents 对空文件返回空 base64；缺失内容或非空文件的占位符仍需回退。
      if (!data.sha || !Number.isInteger(data.size) || data.size < 0) throw new AppError('UNSUPPORTED');
      let { content, encoding } = data;
      if (encoding !== 'base64' || typeof content !== 'string' || (content === '' && data.size !== 0)) {
        const blob = await this.octokit.git.getBlob({
          owner: this.owner,
          repo: this.name,
          file_sha: data.sha,
          request: { signal },
        });
        if (blob.data.sha !== data.sha || blob.data.size !== data.size) throw new AppError('UNSUPPORTED');
        content = blob.data.content;
        encoding = blob.data.encoding;
      }
      if (encoding !== 'base64' || typeof content !== 'string') throw new AppError('UNSUPPORTED');
      try {
        const bytes = base64ToBytes(content);
        if (bytes.length !== data.size || bytes.includes(0)) throw new AppError('UNSUPPORTED');
        return { path, text: fileDecoder.decode(bytes), sha: data.sha, size: data.size };
      } catch {
        // 无效的 Base64 或 UTF-8 不能被误报为网络故障。
        throw new AppError('UNSUPPORTED');
      }
    });
  }

  async readFiles(paths: string[]): Promise<FileContent[]> {
    const unique = [...new Set(paths.filter((path) => path.trim().length > 0))];
    if (unique.length === 0) return [];

    const files: FileContent[] = [];
    for (let index = 0; index < unique.length; index += GRAPHQL_BATCH_SIZE) {
      const chunk = unique.slice(index, index + GRAPHQL_BATCH_SIZE);
      if (this.graphqlDisabled) {
        files.push(...(await this.readFilesRest(chunk)));
        continue;
      }
      try {
        files.push(...(await this.readFilesGraphql(chunk)));
      } catch {
        // A single GraphQL failure should not break the dashboard: fall back to
        // the per-file Contents API and remember the failure for this session.
        this.graphqlDisabled = true;
        files.push(...(await this.readFilesRest(chunk)));
      }
    }
    return files;
  }

  private async readFilesRest(paths: string[]): Promise<FileContent[]> {
    const files: FileContent[] = [];
    for (let index = 0; index < paths.length; index += REST_FALLBACK_CONCURRENCY) {
      const slice = paths.slice(index, index + REST_FALLBACK_CONCURRENCY);
      const results = await Promise.allSettled(slice.map((path) => this.readFile(path)));
      files.push(...results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : [])));
    }
    return files;
  }

  private async readFilesGraphql(paths: string[]): Promise<FileContent[]> {
    const variables: Record<string, string> = { owner: this.owner, name: this.name };
    const definitions = ['$owner: String!', '$name: String!'];
    const aliases = paths.map((path, index) => {
      variables[`e${index}`] = `${this.branch}:${path}`;
      definitions.push(`$e${index}: String!`);
      return `f${index}: object(expression: $e${index}) { ... on Blob { oid byteSize isBinary isTruncated text } }`;
    });
    const query = `query(${definitions.join(', ')}) { repository(owner: $owner, name: $name) { ${aliases.join('\n')} } }`;

    const response = await this.fetchImpl(GRAPHQL_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': API_VERSION,
      },
      body: JSON.stringify({ query, variables }),
    });
    this.reportRate(response.headers);
    if (!response.ok) throw new Error(`GraphQL request failed with ${response.status}`);

    const payload = (await response.json()) as GraphqlPayload;
    if (payload.errors?.length || !payload.data?.repository) {
      throw new Error(payload.errors?.[0]?.message ?? 'GraphQL repository response missing');
    }

    const repository = payload.data.repository;
    const files: FileContent[] = [];
    paths.forEach((path, index) => {
      const blob = repository[`f${index}`];
      if (!blob?.oid || blob.isBinary || blob.isTruncated || typeof blob.text !== 'string') return;
      if (!Number.isInteger(blob.byteSize) || blob.byteSize < 0 || blob.byteSize > MAX_FILE_BYTES) return;
      if ((blob.text === '') !== (blob.byteSize === 0)) return;
      files.push({ path, text: blob.text, sha: blob.oid, size: blob.byteSize });
    });
    return files;
  }

  async readBlob(sha: string): Promise<Uint8Array> {
    return this.call(async () => {
      const { data } = await this.octokit.git.getBlob({
        owner: this.owner,
        repo: this.name,
        file_sha: sha,
      });
      return base64ToBytes(data.content);
    });
  }

  async writeFile(input: FileWriteInput): Promise<CommitResult> {
    if (encodeUtf8(input.text).byteLength > MAX_FILE_BYTES)
      throw new AppError('UNSUPPORTED', { message: t('errors.live.fileTooLarge', { count: MAX_FILE_BYTES }) });
    return this.call(async () => {
      const { data } = await this.octokit.repos.createOrUpdateFileContents({
        owner: this.owner,
        repo: this.name,
        path: input.path,
        message: input.message,
        content: bytesToBase64(encodeUtf8(input.text)),
        branch: input.branch,
        ...(input.sha ? { sha: input.sha } : {}),
      });
      return {
        sha: data.commit.sha ?? '',
        message: input.message,
        htmlUrl: data.commit.html_url ?? undefined,
        contentSha: data.content?.sha,
      };
    });
  }

  async deleteFile(input: FileDeleteInput): Promise<CommitResult> {
    return this.call(async () => {
      const { data } = await this.octokit.repos.deleteFile({
        owner: this.owner,
        repo: this.name,
        path: input.path,
        message: input.message,
        sha: input.sha,
        branch: input.branch,
      });
      return {
        sha: data.commit.sha ?? '',
        message: input.message,
        htmlUrl: data.commit.html_url ?? undefined,
      };
    });
  }

  async moveFile(input: FileMoveInput, confirmed?: MoveConflict): Promise<CommitResult> {
    if (encodeUtf8(input.text).byteLength > MAX_FILE_BYTES)
      throw new AppError('UNSUPPORTED', { message: t('errors.live.fileTooLarge', { count: MAX_FILE_BYTES }) });
    return this.call(async () => {
      const readHead = async () =>
        (
          await this.octokit.request('GET /repos/{owner}/{repo}/git/ref/heads/{branch}', {
            owner: this.owner,
            repo: this.name,
            branch: input.branch,
          })
        ).data.object.sha as string;
      const headSha = await readHead();
      if (!headSha) throw staleMove();
      const headCommit = await this.octokit.request('GET /repos/{owner}/{repo}/git/commits/{commit_sha}', {
        owner: this.owner,
        repo: this.name,
        commit_sha: headSha,
      });
      const treeSha = headCommit.data.tree.sha;
      if (!headSha || !treeSha || !input.sha) throw new AppError('CONFLICT');
      // 同一提交的完整树才能证明目标不存在，截断或不完整时拒绝移动。
      const { data } = await this.octokit.git.getTree({
        owner: this.owner,
        repo: this.name,
        tree_sha: treeSha,
        recursive: '1',
      });
      const unsafe = () => new AppError('CONFLICT', { detail: t('editor.move.unsafe') });
      if (data.sha !== treeSha || data.truncated !== false || !Array.isArray(data.tree)) throw unsafe();
      const seen = new Set<string>();
      let source = '',
        target: string | null = null;
      for (const item of data.tree) {
        if (
          !item.path ||
          !item.type ||
          !item.sha ||
          seen.has(item.path) ||
          (item.type !== 'tree' && input.to.startsWith(`${item.path}/`)) ||
          item.path.startsWith(`${input.to}/`)
        )
          throw unsafe();
        seen.add(item.path);
        if (item.path !== input.from && item.path !== input.to) continue;
        if (item.type !== 'blob' || (item.mode && !['100644', '100755'].includes(item.mode))) throw unsafe();
        if (item.path === input.from) source = item.sha;
        else target = item.sha;
      }
      verifyMove(input, { head: headSha, tree: treeSha, source, target }, confirmed);
      const tree = await this.octokit.request('POST /repos/{owner}/{repo}/git/trees', {
        owner: this.owner,
        repo: this.name,
        base_tree: headCommit.data.tree.sha,
        tree: [
          { path: input.to, mode: '100644', type: 'blob', content: input.text },
          { path: input.from, mode: '100644', type: 'blob', sha: null },
        ] as never,
      });
      const commit = await this.octokit.request('POST /repos/{owner}/{repo}/git/commits', {
        owner: this.owner,
        repo: this.name,
        message: input.message,
        tree: tree.data.sha,
        parents: [headSha],
      });
      // 确认后建树、建提交期间分支也可能已变化。最后仍由非强制更新防止并发覆盖。
      if (confirmed && (await readHead()) !== headSha) throw staleMove();
      await this.octokit.request('PATCH /repos/{owner}/{repo}/git/refs/heads/{branch}', {
        owner: this.owner,
        repo: this.name,
        branch: input.branch,
        sha: commit.data.sha,
        force: false,
      });
      return {
        sha: commit.data.sha,
        message: input.message,
        htmlUrl: commit.data.html_url ?? undefined,
      };
    });
  }
}
