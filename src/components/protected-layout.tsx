import { useLayoutEffect, useMemo } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { MissingRepoToken } from '@/components/missing-repo-token';
import { DemoGatewayProvider, GatewayProvider, isDemoRequested } from '@/lib/gateway/context';
import { LiveGateway } from '@/lib/github/live';
import { unlockReturnState } from '@/lib/navigation/unlock-return';
import { repoTokenKey } from '@/lib/repos/identity';
import { vaultSession } from '@/lib/vault/session';
import { useRateLimit } from '@/stores/rate-limit';
import { useSettings } from '@/stores/settings';
import { useVault } from '@/stores/vault';

export function ProtectedLayout() {
  const settings = useSettings();
  const vault = useVault();
  const location = useLocation();
  const demo = isDemoRequested();
  // 入口链接的 demo 参数在哈希路由内，切页会丢失。同步到页面查询串，保留路由和历史状态。
  useLayoutEffect(() => {
    if (!demo) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('demo') === '1') return;
    url.searchParams.set('demo', '1');
    window.history.replaceState(window.history.state, '', url);
  }, [demo]);

  const repo = settings.repo;
  const token = !demo && repo && vault.status === 'unlocked' ? vaultSession.getTokenForRepo(repoTokenKey(repo)) : null;

  const gateway = useMemo(() => {
    if (!repo || vault.status !== 'unlocked' || !token) return null;
    return new LiveGateway({
      token,
      owner: repo.owner,
      name: repo.name,
      branch: repo.branch,
      onRateLimit: (info) => useRateLimit.getState().set(info),
    });
  }, [repo, vault.status, token]);

  if (demo) {
    return (
      <DemoGatewayProvider daybook={new URLSearchParams(window.location.search).get('daybook') === '1'}>
        <Outlet />
      </DemoGatewayProvider>
    );
  }

  if (!repo || vault.status === 'empty') {
    return <Navigate to="/setup" replace state={location.pathname === '/edit' ? unlockReturnState(location) : null} />;
  }
  if (vault.status === 'locked') return <Navigate to="/unlock" replace state={unlockReturnState(location)} />;
  if (!token) return <MissingRepoToken repo={repo} />;
  if (!gateway) return <Navigate to="/unlock" replace state={unlockReturnState(location)} />;

  const info = {
    owner: repo.owner,
    name: repo.name,
    defaultBranch: repo.branch,
    private: true,
    canPush: true,
    htmlUrl: `https://github.com/${repo.owner}/${repo.name}`,
  };

  return (
    <GatewayProvider mode="live" gateway={gateway} repo={info} config={settings.content}>
      <Outlet />
    </GatewayProvider>
  );
}
