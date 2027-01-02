import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type AppSettings, DEFAULT_SETTINGS } from '@/types';

const mockState = vi.hoisted(() => ({
  settings: structuredClone(null as unknown as AppSettings),
  loaded: true,
  loadError: null as string | null,
  retryLoad: vi.fn(),
  patchSettings: vi.fn(),
  sendMessage: vi.fn(),
  clearAllSnapshots: vi.fn(),
  emptyTrash: vi.fn(),
  purgeExpiredTrash: vi.fn(),
  appendIgnoredNativeBookmarkIds: vi.fn(),
  clearReadyNativeCleanupQueue: vi.fn(),
  setSettings: vi.fn(),
  cleanupGrant: undefined as
    | { key: 'current'; id: string; origin: string; username: string; after: number }
    | undefined,
  cleanupPendingCount: 0,
  stats: {
    bookmarkCount: 12,
    snapshotCount: 8,
    snapshotCompressedBytes: 42_000,
    snapshotRawChars: 18_500,
    estimatedHotBytes: 9_600,
    pendingAiCount: 0,
    reviewAiCount: 1,
    starredCount: 3,
    trashCount: 2,
  },
}));

vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (querier?: () => unknown) => {
    const src = querier?.toString() ?? '';
    if (src.includes('nativeCleanupGrant')) return mockState.cleanupGrant;
    if (src.includes('nativeCleanupQueue')) return mockState.cleanupPendingCount;
    return undefined;
  },
}));

vi.mock('@/core/sync/native-cleanup-state', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/sync/native-cleanup-state')>();
  return {
    ...actual,
    clearReadyNativeCleanupQueue: (...args: unknown[]) =>
      mockState.clearReadyNativeCleanupQueue(...args),
  };
});

vi.mock('@/ui/hooks/useNativeProgress', () => ({
  useNativeProgress: () => null,
}));

vi.mock('@/ui/hooks/useVaultData', () => ({
  useSystemPrefersDark: () => false,
  useAppSettings: () => ({
    settings: mockState.settings,
    setSettings: mockState.setSettings,
    loaded: mockState.loaded,
    loadError: mockState.loadError,
    retryLoad: mockState.retryLoad,
  }),
  useVaultFolders: () => [
    {
      id: 'inbox',
      name: '待整理',
      description: '新收藏尚未归类',
      icon: 'folder-open',
      color: '#94a3b8',
      order: 0,
      isSystem: true,
      createdAt: 1,
    },
    {
      id: 'tools',
      name: '开源工具',
      description: '工具脚本',
      icon: 'terminal',
      color: '#6366f1',
      order: 1,
      createdAt: 2,
    },
  ],
  useVaultLibrary: () => ({
    bookmarks: [],
    trashBookmarks: [],
    stats: mockState.stats,
  }),
}));

vi.mock('@/core/settings/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/settings/store')>();
  return {
    ...actual,
    patchSettings: (...args: unknown[]) => mockState.patchSettings(...args),
    appendIgnoredNativeBookmarkIds: (...args: unknown[]) =>
      mockState.appendIgnoredNativeBookmarkIds(...args),
  };
});

vi.mock('@/core/messaging/protocol', () => ({
  sendMessage: (...args: unknown[]) => mockState.sendMessage(...args),
}));

vi.mock('@/core/db/repository', () => ({
  applyAiSuggestionsBatch: vi.fn(),
  applyAiSuggestionToBookmark: vi.fn(),
  clearAllSnapshots: (...args: unknown[]) => mockState.clearAllSnapshots(...args),
  createFolder: vi.fn(),
  deleteEmptyFolders: vi.fn(),
  deleteTagsFromAllBookmarks: vi.fn(),
  dismissAiSuggestionsBatch: vi.fn(),
  emptyTrash: (...args: unknown[]) => mockState.emptyTrash(...args),
  mergeOrDeleteFolder: vi.fn(),
  purgeExpiredTrash: (...args: unknown[]) => mockState.purgeExpiredTrash(...args),
  renameOrMergeTag: vi.fn(),
  reorderFolders: vi.fn(),
  updateFolder: vi.fn(),
}));

import { SettingsCenter } from '@/ui/components/SettingsCenter';

describe('SettingsCenter 七页设置中心（阶段 4）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.loaded = true;
    mockState.loadError = null;
    mockState.cleanupGrant = undefined;
    mockState.cleanupPendingCount = 0;
    mockState.clearReadyNativeCleanupQueue.mockResolvedValue(2);
    mockState.settings = structuredClone(DEFAULT_SETTINGS);
    mockState.settings.llm.apiKey = 'sk-existing-placeholder';
    mockState.settings.llm.maxInputChars = 2200;
    mockState.settings.llm.timeoutMs = 30_000;
    mockState.settings.reader.fontSize = 19;
    mockState.settings.reader.readingTheme = 'paper';
    mockState.settings.sync.provider = 'webdav';
    mockState.settings.sync.webdavUrl = 'https://dav.example.com/dav';
    mockState.settings.sync.webdavUsername = 'demo-user';
    mockState.settings.sync.webdavPassword = 'webdav-secret-placeholder';
    mockState.settings.sync.gistToken = 'ghp-secret-placeholder';
    mockState.settings.sync.gistId = 'gist_abc123';
    mockState.settings.nativeSync.ignoredBookmarkIds = ['999:1'];

    mockState.setSettings.mockImplementation((next: AppSettings) => {
      mockState.settings = next;
    });
    mockState.patchSettings.mockImplementation(async (patch: Record<string, unknown>) => {
      const merged = {
        ...mockState.settings,
        ...patch,
        llm: { ...mockState.settings.llm, ...((patch.llm as object) ?? {}) },
        privacy: { ...mockState.settings.privacy, ...((patch.privacy as object) ?? {}) },
        sync: { ...mockState.settings.sync, ...((patch.sync as object) ?? {}) },
        nativeSync: { ...mockState.settings.nativeSync, ...((patch.nativeSync as object) ?? {}) },
        reader: { ...mockState.settings.reader, ...((patch.reader as object) ?? {}) },
      };
      mockState.settings = merged;
      return merged;
    });
    mockState.sendMessage.mockImplementation(async (type: string) => {
      if (type === 'getBatchSnapshotJobState') return null;
      return {
        ok: true,
        latencyMs: 42,
        endpoint: 'https://api.openai.com/v1/chat/completions',
        thinkingDisabled: true,
      };
    });
    mockState.clearAllSnapshots.mockResolvedValue(8);
    mockState.emptyTrash.mockResolvedValue({
      deletedCount: 2,
      freedSnapshotBytes: 1024,
      deletedNativeIds: [],
    });
    mockState.purgeExpiredTrash.mockResolvedValue({ deletedCount: 0 });
  });

  it('未完成加载前展示骨架占位且不开放编辑表单', () => {
    mockState.loaded = false;
    render(<SettingsCenter mode="page" initialTab="llm" />);

    expect(screen.getByTestId('settings-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('llm-base-url')).not.toBeInTheDocument();
  });

  it('分区保存 AI 助手不会覆盖 reader 排版偏好，且测试连通性不会自动保存', async () => {
    const user = userEvent.setup();
    render(<SettingsCenter mode="page" initialTab="llm" />);

    const modelInput = screen.getByTestId('llm-model');
    await user.clear(modelInput);
    await user.type(modelInput, 'deepseek-chat');

    // 测试连通性仅使用草稿探测，不触发 patchSettings
    await user.click(screen.getByRole('button', { name: '测试连通性' }));
    await waitFor(() => {
      expect(screen.getByTestId('llm-test-result')).toHaveTextContent('模型连通成功');
    });
    expect(mockState.patchSettings).not.toHaveBeenCalled();

    // 显式保存：仅传 llm / privacy / autoClassifyOnSave，不含 reader / sync / nativeSync
    await user.click(screen.getByRole('button', { name: '保存模型与隐私设置' }));
    await waitFor(() => {
      expect(mockState.patchSettings).toHaveBeenCalledTimes(1);
    });
    const firstCall = mockState.patchSettings.mock.calls[0];
    expect(firstCall).toBeDefined();
    const callArg = firstCall?.[0] as Record<string, unknown>;
    expect(Object.keys(callArg).sort()).toEqual(['autoClassifyOnSave', 'llm', 'privacy']);
    expect((callArg.llm as AppSettings['llm']).model).toBe('deepseek-chat');
    expect((callArg.llm as AppSettings['llm']).timeoutMs).toBe(30_000);
    expect(mockState.settings.reader.fontSize).toBe(19);
    expect(mockState.settings.reader.readingTheme).toBe('paper');
  });

  it('未保存草稿在切页时拦截并支持取消/放弃/保存', async () => {
    const user = userEvent.setup();
    render(<SettingsCenter mode="page" initialTab="llm" />);

    await user.type(screen.getByTestId('llm-provider-name'), ' 备用');
    expect(screen.getByTestId('settings-unsaved-badge')).toBeInTheDocument();

    await user.click(screen.getByTestId('tab-general'));
    expect(screen.getByTestId('settings-dirty-guard')).toBeInTheDocument();
    expect(screen.getByTestId('settings-page-llm')).toBeInTheDocument();

    // 取消保留修改并停留在当前页
    await user.click(screen.getByTestId('dirty-guard-cancel-btn'));
    expect(screen.queryByTestId('settings-dirty-guard')).not.toBeInTheDocument();
    expect(screen.getByTestId('llm-provider-name')).toHaveValue('DeepSeek 备用');

    // 放弃修改后允许切页且不落库
    await user.click(screen.getByTestId('tab-general'));
    await user.click(screen.getByTestId('dirty-guard-discard-btn'));
    expect(screen.getByTestId('settings-page-general')).toBeInTheDocument();
    expect(mockState.patchSettings).not.toHaveBeenCalled();
  });

  it('保存失败保留用户输入并显示重试按钮，重试成功后落库', async () => {
    const user = userEvent.setup();
    mockState.patchSettings.mockRejectedValueOnce(new Error('quota exceeded'));
    render(<SettingsCenter mode="page" initialTab="llm" />);

    const nameInput = screen.getByTestId('llm-provider-name');
    await user.clear(nameInput);
    await user.type(nameInput, '我的中转站');

    await user.click(screen.getByRole('button', { name: '保存模型与隐私设置' }));
    await waitFor(() => {
      expect(screen.getByTestId('settings-error-banner')).toHaveTextContent('quota exceeded');
    });
    expect(screen.queryByTestId('options-notice')).not.toBeInTheDocument();
    expect(screen.getByTestId('llm-provider-name')).toHaveValue('我的中转站');

    await user.click(screen.getByTestId('settings-retry-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('options-notice')).toHaveTextContent('配置已安全保存');
    });
    expect(mockState.settings.llm.providerName).toBe('我的中转站');
  });

  it('切换云同步服务不清除另一服务配置，清空快照与回收站均需显式确认', async () => {
    const user = userEvent.setup();
    render(<SettingsCenter mode="page" initialTab="sync" />);

    // 切换 WebDAV -> Gist -> 保存：WebDAV 字段依然保留
    await user.selectOptions(screen.getByTestId('sync-provider-select'), 'gist');
    expect(screen.getByTestId('sync-gist-token')).toHaveValue('ghp-secret-placeholder');
    await user.click(screen.getByRole('button', { name: '保存同步配置' }));
    await waitFor(() => {
      expect(mockState.patchSettings).toHaveBeenCalledTimes(1);
    });
    expect(mockState.settings.sync.provider).toBe('gist');
    expect(mockState.settings.sync.webdavUrl).toBe('https://dav.example.com/dav');
    expect(mockState.settings.sync.webdavPassword).toBe('webdav-secret-placeholder');

    // 清空快照：先确认再执行，取消零写入
    await user.click(screen.getByTestId('settings-clear-snapshots-btn'));
    expect(screen.getByTestId('confirm-clear-snapshots-bar')).toHaveTextContent('8 份离线快照');
    await user.click(screen.getByTestId('cancel-clear-snapshots-btn'));
    expect(mockState.clearAllSnapshots).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('settings-clear-snapshots-btn'));
    await user.click(screen.getByTestId('confirm-clear-snapshots-btn'));
    await waitFor(() => {
      expect(mockState.clearAllSnapshots).toHaveBeenCalledTimes(1);
    });

    // 清空回收站：先确认再执行，取消零写入
    await user.click(screen.getByTestId('settings-empty-trash-btn'));
    expect(screen.getByTestId('confirm-empty-trash-bar')).toHaveTextContent('2 篇收藏');
    await user.click(screen.getByTestId('cancel-empty-trash-btn'));
    expect(mockState.emptyTrash).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('settings-empty-trash-btn'));
    await user.click(screen.getByTestId('confirm-empty-trash-btn'));
    await waitFor(() => {
      expect(mockState.emptyTrash).toHaveBeenCalledTimes(1);
    });
  });

  it('首次读取配置失败展示错误与重新加载按钮，绝不写入默认值', async () => {
    const user = userEvent.setup();
    mockState.loaded = false;
    mockState.loadError = 'storage read failed';
    render(<SettingsCenter mode="page" initialTab="llm" />);

    expect(screen.getByTestId('settings-load-error')).toHaveTextContent('storage read failed');
    expect(screen.queryByTestId('settings-loading')).not.toBeInTheDocument();
    expect(screen.queryByTestId('llm-base-url')).not.toBeInTheDocument();
    expect(mockState.patchSettings).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('settings-reload-btn'));
    expect(mockState.retryLoad).toHaveBeenCalledTimes(1);
  });

  it('保存失败后继续修改再点重试会保存最新草稿而非旧值', async () => {
    const user = userEvent.setup();
    mockState.patchSettings.mockRejectedValueOnce(new Error('temporary error'));
    render(<SettingsCenter mode="page" initialTab="sync" />);

    const userField = screen.getByTestId('sync-webdav-username');
    await user.clear(userField);
    await user.type(userField, 'first-draft');
    await user.click(screen.getByRole('button', { name: '保存同步配置' }));

    await waitFor(() => {
      expect(screen.getByTestId('settings-retry-btn')).toBeVisible();
    });

    await user.clear(userField);
    await user.type(userField, 'corrected-draft');
    await user.click(screen.getByTestId('settings-retry-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('options-notice')).toHaveTextContent('配置已安全保存');
    });
    expect(mockState.settings.sync.webdavUsername).toBe('corrected-draft');
    expect(mockState.settings.reader.fontSize).toBe(19);
  });

  it('阅读与收藏页显图语义正确（勾选=显图，取消=无图极速）', async () => {
    const user = userEvent.setup();
    render(<SettingsCenter mode="page" initialTab="reading" />);

    const imgToggle = screen.getByTestId('setting-show-snapshot-images');
    expect(imgToggle).toBeChecked();

    await user.click(imgToggle);
    await waitFor(() => {
      expect(mockState.patchSettings).toHaveBeenCalledWith({ showSnapshotImages: false });
    });
    expect(screen.getByTestId('options-notice')).toHaveTextContent('无图极速模式');
  });

  it('原站同步页展示清理生效起点与待核实队列并支持清空，修改账号输入自动收起确认卡片', async () => {
    const user = userEvent.setup();
    mockState.settings.nativeSync.baseOrigin = 'https://linux.do';
    mockState.settings.nativeSync.username = 'alice';
    mockState.cleanupGrant = {
      key: 'current',
      id: 'grant-1',
      origin: 'https://linux.do',
      username: 'alice',
      after: Date.parse('2026-12-29T12:00:00.999Z'),
    };
    mockState.cleanupPendingCount = 2;

    const { rerender } = render(<SettingsCenter mode="page" initialTab="import" />);

    expect(screen.getByTestId('native-cleanup-status')).toHaveTextContent('生效起点：');
    expect(screen.getByTestId('native-cleanup-pending-count')).toHaveTextContent('2');
    await user.click(screen.getByTestId('native-cleanup-clear-queue-btn'));
    await waitFor(() => {
      expect(mockState.clearReadyNativeCleanupQueue).toHaveBeenCalledWith('grant-1');
    });
    expect(screen.getByTestId('options-notice')).toHaveTextContent(
      '已清空 2 条待核实清理队列，开关与生效起点保持不变',
    );
    expect(mockState.sendMessage).not.toHaveBeenCalledWith('setNativeCleanup', expect.anything());

    // 关闭授权后点击开启弹出确认卡片，修改用户名不再匹配时自动收起
    mockState.cleanupGrant = undefined;
    mockState.cleanupPendingCount = 0;
    rerender(<SettingsCenter mode="page" initialTab="import" />);

    await user.click(screen.getByTestId('native-cleanup-toggle'));
    expect(screen.getByTestId('native-cleanup-confirmation')).toHaveTextContent('@alice');

    const userInput = screen.getByTestId('import-username');
    await user.clear(userInput);
    await user.type(userInput, 'bob');
    await waitFor(() => {
      expect(screen.queryByTestId('native-cleanup-confirmation')).not.toBeInTheDocument();
    });
  });

  it('设置导航中「原站同步」位于「AI 助手」下方，且支持选择新增 6 套护眼主题', async () => {
    const user = userEvent.setup();
    render(<SettingsCenter mode="page" initialTab="general" />);

    const navOrder = [
      'tab-general',
      'tab-reading',
      'tab-llm',
      'tab-import',
      'tab-rules',
      'tab-sync',
      'tab-help',
    ];
    const navButtons = navOrder.map((id) => screen.getByTestId(id));
    for (let i = 0; i < navButtons.length - 1; i++) {
      expect(
        navButtons[i]!.compareDocumentPosition(navButtons[i + 1]!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }

    await user.click(screen.getByTestId('setting-day-theme-sage'));
    await waitFor(() => {
      expect(mockState.patchSettings).toHaveBeenCalledWith({ dayTheme: 'sage' });
    });

    await user.click(screen.getByTestId('setting-night-theme-nord'));
    await waitFor(() => {
      expect(mockState.patchSettings).toHaveBeenCalledWith({ nightTheme: 'nord', theme: 'nord' });
    });

    await user.click(screen.getByTestId('setting-night-theme-dusk'));
    await waitFor(() => {
      expect(mockState.patchSettings).toHaveBeenCalledWith({ nightTheme: 'dusk', theme: 'dusk' });
    });
  });

  it('外观与主题以分段胶囊 + 4×1 白天色卡 + 4×2 夜间色卡与当前生效摘要紧凑呈现', async () => {
    const user = userEvent.setup();
    render(<SettingsCenter mode="page" initialTab="general" />);

    // 1 行分段胶囊：默认 theme=charcoal -> 夜间模式选中
    const sysBtn = screen.getByTestId('setting-theme-mode-system');
    const dayBtn = screen.getByTestId('setting-theme-mode-day');
    const nightBtn = screen.getByTestId('setting-theme-mode-night');
    expect(sysBtn).toHaveAttribute('aria-pressed', 'false');
    expect(dayBtn).toHaveAttribute('aria-pressed', 'false');
    expect(nightBtn).toHaveAttribute('aria-pressed', 'true');

    // 白天 4 套色卡：均含迷你缩略色窗与 2-4 字风味标签
    const dayExpectations = [
      ['light', '清爽高亮'],
      ['paper', '米色护眼'],
      ['sage', '鼠尾草绿'],
      ['mist', '冷雾靛蓝'],
    ] as const;
    for (const [id, tag] of dayExpectations) {
      const card = screen.getByTestId(`setting-day-theme-${id}`);
      expect(card).toHaveTextContent(tag);
      expect(card.getAttribute('title')).toBeTruthy();
      expect(card.querySelector(`[data-swatch-preview="${id}"]`)).toBeInTheDocument();
    }
    expect(
      screen.getByTestId('setting-day-theme-light').querySelector('[data-swatch-check="true"]'),
    ).toBeInTheDocument();

    // 夜间 7 套色卡 + 第 8 格当前生效色板摘要
    const nightExpectations = [
      ['charcoal', '中性炭灰'],
      ['classic-dark', '蓝灰经典'],
      ['warm-night', '低蓝暖夜'],
      ['forest', '深松薄荷'],
      ['oled', '极黑 OLED'],
      ['nord', 'Nord 冰蓝'],
      ['dusk', '低饱和暮紫'],
    ] as const;
    for (const [id, tag] of nightExpectations) {
      const card = screen.getByTestId(`setting-night-theme-${id}`);
      expect(card).toHaveTextContent(tag);
      expect(card.getAttribute('title')).toBeTruthy();
      expect(card.querySelector(`[data-swatch-preview="${id}"]`)).toBeInTheDocument();
    }
    expect(
      screen
        .getByTestId('setting-night-theme-charcoal')
        .querySelector('[data-swatch-check="true"]'),
    ).toBeInTheDocument();

    const activeSummary = screen.getByTestId('setting-active-theme-summary');
    expect(activeSummary).toHaveTextContent('当前生效');
    expect(activeSummary).toHaveTextContent('炭灰');
    expect(activeSummary.querySelector('[data-swatch-pill="charcoal"]')).toBeInTheDocument();

    // 切换到白天模式与跟随系统模式
    await user.click(dayBtn);
    await waitFor(() => {
      expect(mockState.patchSettings).toHaveBeenCalledWith({ theme: 'light' });
    });

    await user.click(sysBtn);
    await waitFor(() => {
      expect(mockState.patchSettings).toHaveBeenCalledWith({ theme: 'system' });
    });
  });

  it('阅读与收藏页阅读主题选项使用三色微缩色块并与实时预览联动', () => {
    render(<SettingsCenter mode="page" initialTab="reading" />);

    expect(
      screen
        .getByTestId('setting-reader-theme-follow')
        .querySelector('[data-swatch-pill="follow"]'),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('setting-reader-theme-dusk').querySelector('[data-swatch-pill="dusk"]'),
    ).toBeInTheDocument();

    const preview = screen.getByTestId('settings-reader-preview');
    expect(preview).toHaveTextContent('暖纸');
    expect(preview).toHaveTextContent('19px');
  });
});
