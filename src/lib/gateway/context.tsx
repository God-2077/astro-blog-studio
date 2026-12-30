import { createContext, type ReactNode, useContext, useEffect, useMemo } from 'react';
import { daybookDemoConfig, daybookDemoRepo, daybookDemoSeed, demoContentConfig, demoRepo } from '@/lib/demo/fixtures';
import { FixtureGateway } from '@/lib/github/fixture';
import type { GitHubGateway, RepoInfo } from '@/lib/github/types';
import { useRateLimit } from '@/stores/rate-limit';

export type AppMode = 'demo' | 'live';

export interface StudioConfig {
  rootDir: string;
  daybook: boolean;
  extensions: string[];
  excludes: string[];
  timezone: string;
}

export interface GatewayValue {
  mode: AppMode;
  gateway: GitHubGateway;
  repo: RepoInfo;
  config: StudioConfig;
  key: string;
}

const GatewayContext = createContext<GatewayValue | null>(null);

export function GatewayProvider({
  mode,
  gateway,
  repo,
  config,
  children,
}: {
  mode: AppMode;
  gateway: GitHubGateway;
  repo: RepoInfo;
  config: StudioConfig;
  children: ReactNode;
}) {
  const value = useMemo<GatewayValue>(
    () => ({
      mode,
      gateway,
      repo,
      config,
      key: `${mode}:${repo.owner}/${repo.name}@${repo.defaultBranch}:${config.rootDir}:${config.daybook ? 'daybook' : 'blog'}`,
    }),
    [mode, gateway, repo, config],
  );
  return <GatewayContext.Provider value={value}>{children}</GatewayContext.Provider>;
}

export function useGateway(): GatewayValue {
  const value = useContext(GatewayContext);
  if (!value) throw new Error('useGateway must be used inside GatewayProvider');
  return value;
}

export function DemoGatewayProvider({ children, daybook }: { children: ReactNode; daybook: boolean }) {
  // 两个示例仓库各自保留会话内的修改，刷新才重置。
  const blog = useMemo(() => new FixtureGateway(), []);
  const journal = useMemo(() => new FixtureGateway(daybookDemoSeed, daybookDemoRepo), []);
  const setRate = useRateLimit((state) => state.set);

  useEffect(() => {
    setRate({ limit: 5000, remaining: 4812, resetAt: Date.now() + 38 * 60_000 });
  }, [setRate]);

  return (
    <GatewayProvider
      mode="demo"
      key={daybook ? 'daybook' : 'blog'}
      gateway={daybook ? journal : blog}
      repo={daybook ? daybookDemoRepo : demoRepo}
      config={daybook ? daybookDemoConfig : demoContentConfig}
    >
      {children}
    </GatewayProvider>
  );
}

export function isDemoRequested(): boolean {
  if (typeof window === 'undefined') return false;
  const outer = new URLSearchParams(window.location.search).get('demo');
  const hash = window.location.hash;
  const queryIndex = hash.indexOf('?');
  const inner = queryIndex >= 0 ? new URLSearchParams(hash.slice(queryIndex + 1)).get('demo') : null;
  return outer === '1' || inner === '1';
}
