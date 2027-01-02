// @vitest-environment happy-dom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  type CloudSyncDiscoveredGist,
  type CloudSyncDraft,
  CloudSyncPanel,
  type CloudSyncPanelProps,
  type CloudSyncTestResult,
} from '@/ui/components/CloudSyncPanel';

function createBaseDraft(overrides: Partial<CloudSyncDraft> = {}): CloudSyncDraft {
  return {
    provider: 'webdav',
    webdavUrl: '',
    webdavUsername: 'alice@example.com',
    webdavPassword: 'app-password-secret',
    webdavPath: '/dokeep/backup.json',
    gistToken: 'ghp_test_token_123456',
    gistId: '',
    autoSyncEnabled: false,
    autoSyncIntervalMinutes: 15,
    syncSnapshots: false,
    ...overrides,
  };
}

function StatefulCloudSyncPanel({
  initialDraft,
  onChangeSpy,
  ...rest
}: Omit<CloudSyncPanelProps, 'draft' | 'onChange'> & {
  initialDraft: CloudSyncDraft;
  onChangeSpy?: (next: CloudSyncDraft) => void;
}) {
  const [draft, setDraft] = useState<CloudSyncDraft>(initialDraft);
  return (
    <CloudSyncPanel
      {...rest}
      draft={draft}
      onChange={(next) => {
        setDraft(next);
        onChangeSpy?.(next);
      }}
    />
  );
}

describe('CloudSyncPanel 无服务器多端云同步控制面板', () => {
  it('完整保留既有核心 data-testid，且切换服务时保留另一服务凭证字段', async () => {
    const user = userEvent.setup();
    const onChangeSpy = vi.fn();

    render(
      <StatefulCloudSyncPanel
        initialDraft={createBaseDraft({
          provider: 'webdav',
          webdavUrl: 'https://dav.example.com/dav',
        })}
        onChangeSpy={onChangeSpy}
        onSave={vi.fn()}
        onRunSync={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-provider-select')).toHaveValue('webdav');
    expect(screen.getByTestId('sync-webdav-url')).toHaveValue('https://dav.example.com/dav');
    expect(screen.getByTestId('sync-webdav-path')).toHaveValue('/dokeep/backup.json');
    expect(screen.getByTestId('sync-webdav-username')).toHaveValue('alice@example.com');
    expect(screen.getByTestId('sync-webdav-password')).toHaveAttribute('type', 'password');

    // 切换显示密码
    await user.click(screen.getByRole('button', { name: '显示密码' }));
    expect(screen.getByTestId('sync-webdav-password')).toHaveAttribute('type', 'text');

    // 切换到 Gist，原有 Token 完好保留且可显隐切换
    await user.selectOptions(screen.getByTestId('sync-provider-select'), 'gist');
    expect(screen.getByTestId('sync-gist-token')).toHaveValue('ghp_test_token_123456');
    expect(screen.getByTestId('sync-gist-token')).toHaveAttribute('type', 'password');
    expect(screen.getByTestId('sync-gist-id')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: '显示 Token' }));
    expect(screen.getByTestId('sync-gist-token')).toHaveAttribute('type', 'text');

    // 切回 WebDAV，此前配置未被清空
    await user.selectOptions(screen.getByTestId('sync-provider-select'), 'webdav');
    expect(screen.getByTestId('sync-webdav-url')).toHaveValue('https://dav.example.com/dav');
    expect(screen.getByTestId('sync-webdav-password')).toHaveValue('app-password-secret');

    // 切换到 none，隐藏所有云同步专属表单与动作，仅保留保存按钮
    await user.selectOptions(screen.getByTestId('sync-provider-select'), 'none');
    expect(screen.queryByTestId('sync-runtime-banner')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sync-auto-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sync-test-btn')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存同步配置' })).toBeInTheDocument();
  });

  it('WebDAV 快捷服务预设一键填充地址模板、推荐路径并展示对应配置贴士', async () => {
    const user = userEvent.setup();

    render(
      <StatefulCloudSyncPanel
        initialDraft={createBaseDraft({ provider: 'webdav', webdavUrl: '', webdavPath: '' })}
        onSave={vi.fn()}
        onRunSync={vi.fn()}
      />,
    );

    // 坚果云预设
    await user.click(screen.getByTestId('sync-preset-jianguoyun'));
    expect(screen.getByTestId('sync-webdav-url')).toHaveValue('https://dav.jianguoyun.com/dav');
    expect(screen.getByTestId('sync-webdav-path')).toHaveValue('/dokeep/backup.json');
    expect(screen.getByTestId('sync-webdav-preset-tip')).toHaveTextContent('应用专用密码');
    expect(screen.getByTestId('sync-preset-jianguoyun')).toHaveAttribute('aria-pressed', 'true');

    // Alist 预设
    await user.click(screen.getByTestId('sync-preset-alist'));
    expect(screen.getByTestId('sync-webdav-url')).toHaveValue('https://your-alist.example.com/dav');
    expect(screen.getByTestId('sync-webdav-path')).toHaveValue('/dokeep/backup.json');
    expect(screen.getByTestId('sync-webdav-preset-tip')).toHaveTextContent('Alist');

    // Nextcloud 预设
    await user.click(screen.getByTestId('sync-preset-nextcloud'));
    expect(screen.getByTestId('sync-webdav-url')).toHaveValue(
      'https://cloud.example.com/remote.php/dav/files/USERNAME',
    );
    expect(screen.getByTestId('sync-webdav-preset-tip')).toHaveTextContent('USERNAME');

    // 自定义预设清空未改动的模板地址，但保留用户手写地址
    await user.click(screen.getByTestId('sync-preset-custom'));
    expect(screen.getByTestId('sync-webdav-url')).toHaveValue('');
    expect(screen.getByTestId('sync-webdav-path')).toHaveValue('/dokeep/backup.json');
    expect(screen.getByTestId('sync-webdav-preset-tip')).toHaveTextContent('NAS');

    await user.type(screen.getByTestId('sync-webdav-url'), 'https://my-nas.local/webdav');
    await user.click(screen.getByTestId('sync-preset-custom'));
    expect(screen.getByTestId('sync-webdav-url')).toHaveValue('https://my-nas.local/webdav');
  });

  it('GitHub Gist 自动寻库支持空 Token 校验、多库列表回填、空结果提示与错误提示', async () => {
    const user = userEvent.setup();
    const discovered: CloudSyncDiscoveredGist[] = [
      {
        id: 'gist_primary_001',
        description: 'DoKeep 主力知识库',
        filename: 'dokeep-backup.json',
        bookmarkCount: 128,
        isPublic: false,
        updatedAt: Date.now() - 60_000,
      },
      {
        id: 'gist_backup_002',
        description: 'DoKeep 备用库',
        filename: 'dokeep-backup.json',
        bookmarkCount: 42,
        isPublic: true,
        updatedAt: Date.now() - 3_600_000,
      },
    ];
    const onDiscoverGists = vi
      .fn<(token: string) => Promise<CloudSyncDiscoveredGist[]>>()
      .mockResolvedValueOnce(discovered)
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('GitHub API 401 Bad credentials'));

    render(
      <StatefulCloudSyncPanel
        initialDraft={createBaseDraft({ provider: 'gist', gistToken: '', gistId: '' })}
        onSave={vi.fn()}
        onRunSync={vi.fn()}
        onDiscoverGists={onDiscoverGists}
      />,
    );

    // 1. Token 为空时提示并不发起请求
    await user.click(screen.getByTestId('sync-gist-discover-btn'));
    expect(screen.getByTestId('sync-gist-discover-error')).toHaveTextContent('请先填写 GitHub PAT');
    expect(onDiscoverGists).not.toHaveBeenCalled();

    // 2. 填写 Token 后查找到 2 个已有云库并一键回填 Gist ID
    await user.type(screen.getByTestId('sync-gist-token'), '  ghp_live_token  ');
    expect(screen.queryByTestId('sync-gist-discover-error')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('sync-gist-discover-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('sync-gist-discovered-list')).toBeInTheDocument();
    });
    expect(onDiscoverGists).toHaveBeenCalledWith('ghp_live_token');

    const item1 = screen.getByTestId('sync-gist-item-gist_primary_001');
    expect(item1).toHaveTextContent('DoKeep 主力知识库');
    expect(item1).toHaveTextContent('128 条收藏');
    expect(item1).toHaveTextContent('私有');

    await user.click(item1);
    expect(screen.getByTestId('sync-gist-id')).toHaveValue('gist_primary_001');
    expect(item1).toHaveAttribute('aria-pressed', 'true');
    expect(item1).toHaveTextContent('已选中');

    // 3. 返回空列表时显示清晰首次自动创建提示
    await user.click(screen.getByTestId('sync-gist-discover-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('sync-gist-discover-empty')).toHaveTextContent(
        '未找到已有库，首次同步时将自动创建',
      );
    });

    // 4. 异常时展示错误原因
    await user.click(screen.getByTestId('sync-gist-discover-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('sync-gist-discover-error')).toHaveTextContent(
        'GitHub API 401 Bad credentials',
      );
    });
  });

  it('测试连接按钮展示成功诊断（延迟与远端条数）和失败诊断（原因与排查建议）', async () => {
    const user = userEvent.setup();
    const onTestConnection = vi
      .fn<(draft: CloudSyncDraft) => Promise<CloudSyncTestResult>>()
      .mockResolvedValueOnce({
        ok: true,
        message: 'WebDAV 连通正常',
        latencyMs: 138,
        remoteBookmarkCount: 256,
        remoteExists: true,
      })
      .mockResolvedValueOnce({
        ok: false,
        message: '鉴权失败 (HTTP 401)',
        hint: '坚果云请使用应用专用密码而非账户登录密码',
      })
      .mockRejectedValueOnce(new Error('Network timeout'));

    render(
      <StatefulCloudSyncPanel
        initialDraft={createBaseDraft({
          provider: 'webdav',
          webdavUrl: 'https://dav.jianguoyun.com/dav',
        })}
        onSave={vi.fn()}
        onRunSync={vi.fn()}
        onTestConnection={onTestConnection}
      />,
    );

    // 成功诊断
    await user.click(screen.getByTestId('sync-test-btn'));
    await waitFor(() => {
      const card = screen.getByTestId('sync-test-result');
      expect(card).toHaveAttribute('data-test-ok', 'true');
      expect(card).toHaveTextContent('WebDAV 连通正常');
      expect(card).toHaveTextContent('延迟 138 ms');
      expect(card).toHaveTextContent('远端 256 条收藏');
    });

    // 失败诊断含 hint
    await user.click(screen.getByTestId('sync-test-btn'));
    await waitFor(() => {
      const card = screen.getByTestId('sync-test-result');
      expect(card).toHaveAttribute('data-test-ok', 'false');
      expect(card).toHaveTextContent('鉴权失败 (HTTP 401)');
      expect(card).toHaveTextContent('排查建议：坚果云请使用应用专用密码而非账户登录密码');
    });

    // 抛出异常被兜底展示
    await user.click(screen.getByTestId('sync-test-btn'));
    await waitFor(() => {
      const card = screen.getByTestId('sync-test-result');
      expect(card).toHaveAttribute('data-test-ok', 'false');
      expect(card).toHaveTextContent('Network timeout');
    });

    // 切换服务类型自动清除过时诊断卡片
    await user.selectOptions(screen.getByTestId('sync-provider-select'), 'gist');
    expect(screen.queryByTestId('sync-test-result')).not.toBeInTheDocument();
  });

  it('智能自动同步开关与周期选择联动，且正确隔离 WebDAV 快照开关与 Gist 轻量说明', async () => {
    const user = userEvent.setup();

    render(
      <StatefulCloudSyncPanel
        initialDraft={createBaseDraft({
          provider: 'webdav',
          autoSyncEnabled: false,
          autoSyncIntervalMinutes: 15,
          syncSnapshots: false,
        })}
        snapshotStats={{
          snapshotCount: 507,
          snapshotCompressedBytes: 911_360,
        }}
        onSave={vi.fn()}
        onRunSync={vi.fn()}
      />,
    );

    const autoToggle = screen.getByTestId('sync-auto-enabled-toggle');
    const intervalSelect = screen.getByTestId('sync-auto-interval-select');
    expect(autoToggle).not.toBeChecked();
    expect(intervalSelect).toBeDisabled();
    expect(intervalSelect).toHaveValue('15');

    // 开启自动同步后周期下拉可调
    await user.click(autoToggle);
    expect(autoToggle).toBeChecked();
    expect(intervalSelect).toBeEnabled();

    await user.selectOptions(intervalSelect, '30');
    expect(intervalSelect).toHaveValue('30');

    // WebDAV 专属快照同步开关 + 统计信息
    const snapToggle = screen.getByTestId('sync-webdav-snapshots-toggle');
    expect(snapToggle).not.toBeChecked();
    expect(screen.getByTestId('sync-webdav-snapshot-stats')).toHaveTextContent(
      '当前 507 份 · 890.0 KB',
    );
    expect(screen.queryByTestId('sync-gist-snapshot-note')).not.toBeInTheDocument();

    await user.click(snapToggle);
    expect(snapToggle).toBeChecked();

    // 切换至 Gist 后隐藏快照开关，展示极轻隔离说明
    await user.selectOptions(screen.getByTestId('sync-provider-select'), 'gist');
    expect(screen.queryByTestId('sync-webdav-snapshots-toggle')).not.toBeInTheDocument();
    expect(screen.getByTestId('sync-gist-snapshot-note')).toHaveTextContent(
      'Gist 仅同步轻量元数据，另一端可一键/低频补抓正文快照',
    );
  });

  it('实时运行状态条展示状态、错误重试与未决冲突快捷跳转按钮', async () => {
    const user = userEvent.setup();
    const onScrollToConflicts = vi.fn();

    const { rerender } = render(
      <CloudSyncPanel
        draft={createBaseDraft({ provider: 'webdav', autoSyncEnabled: true })}
        runtimeBanner={{
          status: 'error',
          retryCount: 2,
          lastSuccessAt: Date.now() - 120_000,
          lastError: 'WebDAV 临时不可用 (HTTP 503)',
        }}
        onChange={vi.fn()}
        onSave={vi.fn()}
        onRunSync={vi.fn()}
        onScrollToConflicts={onScrollToConflicts}
      />,
    );

    const errorBanner = screen.getByTestId('sync-runtime-banner');
    expect(errorBanner).toHaveAttribute('data-sync-status', 'error');
    expect(errorBanner).toHaveTextContent('异常重试中 (2)');
    expect(errorBanner).toHaveTextContent('WebDAV 临时不可用 (HTTP 503)');
    expect(screen.queryByTestId('sync-banner-conflicts-btn')).not.toBeInTheDocument();

    // 存在冲突时出现「查看下方冲突恢复」快捷按钮
    rerender(
      <CloudSyncPanel
        draft={createBaseDraft({ provider: 'webdav', autoSyncEnabled: true })}
        runtimeBanner={{
          status: 'synced',
          lastSuccessAt: Date.now() - 60_000,
          openConflictCount: 3,
        }}
        onChange={vi.fn()}
        onSave={vi.fn()}
        onRunSync={vi.fn()}
        onScrollToConflicts={onScrollToConflicts}
      />,
    );

    const conflictBanner = screen.getByTestId('sync-runtime-banner');
    expect(conflictBanner).toHaveAttribute('data-sync-status', 'conflict');
    expect(conflictBanner).toHaveTextContent('3 项冲突');

    await user.click(screen.getByTestId('sync-banner-conflicts-btn'));
    expect(onScrollToConflicts).toHaveBeenCalledTimes(1);
  });

  it('底部操作栏完整触发保存、还原修改与合并/推送/拉取，并遵循 saving 与 syncing 禁用态', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const onReset = vi.fn();
    const onRunSync = vi.fn();

    const { rerender } = render(
      <CloudSyncPanel
        draft={createBaseDraft({ provider: 'webdav' })}
        isDirty
        saving={false}
        syncing={false}
        onChange={vi.fn()}
        onSave={onSave}
        onReset={onReset}
        onRunSync={onRunSync}
        onTestConnection={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: '保存同步配置' }));
    expect(onSave).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '还原未保存修改' }));
    expect(onReset).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('sync-run-merge-btn'));
    await user.click(screen.getByTestId('sync-run-push-btn'));
    await user.click(screen.getByTestId('sync-run-pull-btn'));
    expect(onRunSync).toHaveBeenNthCalledWith(1, 'merge');
    expect(onRunSync).toHaveBeenNthCalledWith(2, 'push');
    expect(onRunSync).toHaveBeenNthCalledWith(3, 'pull');

    // saving 与 syncing 状态禁用对应操作按钮
    rerender(
      <CloudSyncPanel
        draft={createBaseDraft({ provider: 'webdav' })}
        isDirty={false}
        saving
        syncing
        activeSyncAction="merge"
        onChange={vi.fn()}
        onSave={onSave}
        onReset={onReset}
        onRunSync={onRunSync}
        onTestConnection={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: '保存中…' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '还原未保存修改' })).not.toBeInTheDocument();
    expect(screen.getByTestId('sync-test-btn')).toBeDisabled();
    expect(screen.getByTestId('sync-run-merge-btn')).toBeDisabled();
    expect(screen.getByTestId('sync-run-push-btn')).toBeDisabled();
    expect(screen.getByTestId('sync-run-pull-btn')).toBeDisabled();
  });

  it('已配置且完成过同步时，连接与自动同步配置默认折叠为紧凑摘要条，点击可随时展开', async () => {
    const user = userEvent.setup();
    render(
      <CloudSyncPanel
        draft={createBaseDraft({
          provider: 'webdav',
          webdavUrl: 'https://dav.jianguoyun.com/dav',
          webdavPath: '/dokeep/backup.json',
          autoSyncEnabled: true,
          autoSyncIntervalMinutes: 15,
          syncSnapshots: true,
          lastSyncedAt: Date.now() - 60_000,
        })}
        onChange={vi.fn()}
        onSave={vi.fn()}
        onRunSync={vi.fn()}
      />,
    );

    // 默认折叠，表单输入框暂隐藏但摘要与折叠开关清晰可见
    expect(screen.getByTestId('sync-connection-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('sync-automation-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('sync-webdav-url')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sync-auto-enabled-toggle')).not.toBeInTheDocument();

    // 点击展开连接配置卡与自动同步卡
    await user.click(screen.getByTestId('sync-connection-toggle'));
    expect(screen.getByTestId('sync-webdav-url')).toHaveValue('https://dav.jianguoyun.com/dav');

    await user.click(screen.getByTestId('sync-automation-toggle'));
    expect(screen.getByTestId('sync-auto-enabled-toggle')).toBeChecked();
  });
});
