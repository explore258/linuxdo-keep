import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { DEFAULT_SETTINGS } from '@/types';
import { OnboardingGuide } from '@/ui/components/OnboardingGuide';

describe('OnboardingGuide 30 秒开箱新手引导组件', () => {
  const createProps = (overrides?: Partial<React.ComponentProps<typeof OnboardingGuide>>) => ({
    settings: structuredClone(DEFAULT_SETTINGS),
    bookmarkCount: 0,
    isReplay: false,
    onSelectTheme: vi.fn().mockResolvedValue(undefined),
    onOpenNativeImport: vi.fn(),
    onOpenAiSettings: vi.fn(),
    onOpenSyncSettings: vi.fn(),
    onDismiss: vi.fn(),
    ...overrides,
  });

  it('完整渲染顶栏、三步轻引导与底部操作栏，所有快捷按钮与外链准确响应', async () => {
    const user = userEvent.setup();
    const props = createProps();

    render(<OnboardingGuide {...props} />);

    expect(screen.getByTestId('onboarding-guide')).toBeInTheDocument();
    expect(screen.getByText('欢迎使用 DoKeep · 30 秒开箱上手')).toBeInTheDocument();
    expect(screen.getByText(/☆ 收藏/)).toBeInTheDocument();
    expect(screen.getByText(/Alt\+K/)).toBeInTheDocument();
    expect(screen.getByText(/Alt\+Shift\+V/)).toBeInTheDocument();
    expect(screen.getByText(/不配置也能 100% 本地离线使用/)).toBeInTheDocument();

    const linuxdoLink = screen.getByRole('link', { name: /去 Linux\.do 逛逛/ });
    expect(linuxdoLink).toHaveAttribute('href', 'https://linux.do');

    // 默认炭灰主题处于选中态
    expect(screen.getByTestId('onboarding-theme-charcoal')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('onboarding-theme-paper')).toHaveAttribute('aria-pressed', 'false');

    // 4 套精选主题切换按钮点击即时回调
    await user.click(screen.getByTestId('onboarding-theme-light'));
    expect(props.onSelectTheme).toHaveBeenCalledWith('light');

    await user.click(screen.getByTestId('onboarding-theme-paper'));
    expect(props.onSelectTheme).toHaveBeenCalledWith('paper');

    await user.click(screen.getByTestId('onboarding-theme-nord'));
    expect(props.onSelectTheme).toHaveBeenCalledWith('nord');

    // 第 2 步：无收藏时展示只读迁移入口
    await user.click(screen.getByTestId('onboarding-import-btn'));
    expect(props.onOpenNativeImport).toHaveBeenCalledTimes(1);

    // 第 3 步：AI 与云同步配置入口
    await user.click(screen.getByTestId('onboarding-ai-btn'));
    expect(props.onOpenAiSettings).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('onboarding-sync-btn'));
    expect(props.onOpenSyncSettings).toHaveBeenCalledTimes(1);

    // 跳过与完成按钮均触发 onDismiss
    await user.click(screen.getByTestId('onboarding-skip-btn'));
    expect(props.onDismiss).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('onboarding-finish-btn'));
    expect(props.onDismiss).toHaveBeenCalledTimes(2);
  });

  it('当 bookmarkCount > 0 时第 2 步显示绿色完成态并隐藏导入按钮，重温模式显示徽章', () => {
    const props = createProps({
      bookmarkCount: 42,
      isReplay: true,
      settings: { ...structuredClone(DEFAULT_SETTINGS), theme: 'paper', dayTheme: 'paper' },
    });

    render(<OnboardingGuide {...props} />);

    expect(screen.getByText('重温引导')).toBeInTheDocument();
    expect(screen.getByTestId('onboarding-theme-paper')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('onboarding-import-done')).toHaveTextContent('已有 42 条收藏');
    expect(screen.queryByTestId('onboarding-import-btn')).not.toBeInTheDocument();
  });

  it('后台 runtime.onInstalled 仅在首次 install 时打开 /vault.html?onboarding=1，update 不触发且异常静默', async () => {
    const setPanelSpy = vi
      .spyOn(fakeBrowser.sidePanel, 'setPanelBehavior')
      .mockResolvedValue(undefined);
    const onCommandSpy = vi
      .spyOn(fakeBrowser.commands.onCommand, 'addListener')
      .mockImplementation(() => undefined);
    const createTabSpy = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as never);
    const getUrlSpy = vi
      .spyOn(fakeBrowser.runtime, 'getURL')
      .mockImplementation((path) => `chrome-extension://test-id${path}`);

    const bgMod = await import('@/entrypoints/background/index');
    bgMod.default.main();

    // 更新安装绝不触发引导页
    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'update', previousVersion: '1.7.0' });
    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'chrome_update' });
    expect(createTabSpy).not.toHaveBeenCalled();

    // 全新安装触发 /vault.html?onboarding=1
    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' });
    expect(createTabSpy).toHaveBeenCalledTimes(1);
    expect(createTabSpy).toHaveBeenCalledWith({
      url: 'chrome-extension://test-id/vault.html?onboarding=1',
    });

    // 异步拒绝与同步抛错均静默捕获，不影响后台运行
    createTabSpy.mockRejectedValueOnce(new Error('tabs unavailable'));
    await expect(
      fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' }),
    ).resolves.toBeDefined();

    getUrlSpy.mockImplementationOnce(() => {
      throw new Error('runtime getURL unavailable');
    });
    await expect(
      fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' }),
    ).resolves.toBeDefined();

    setPanelSpy.mockRestore();
    onCommandSpy.mockRestore();
    getUrlSpy.mockRestore();
    createTabSpy.mockRestore();
  });
});
