import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { HelpCenterPanel } from '@/ui/components/HelpCenterPanel';

describe('HelpCenterPanel 帮助与关于面板', () => {
  it('展示 3 步快速上手、全部快捷键速查、FAQ、版本号并支持快捷跳转到对应设置页', async () => {
    const user = userEvent.setup();
    const onJumpTab = vi.fn();

    render(<HelpCenterPanel appVersion="1.0.0" onJumpTab={onJumpTab} />);

    expect(screen.getByTestId('help-center-panel')).toBeInTheDocument();
    expect(screen.getByText('3 步快速上手 DoKeep')).toBeInTheDocument();
    expect(screen.getByText('Alt + Shift + V')).toBeInTheDocument();
    expect(screen.getByText('J / K 或 ↓ / ↑')).toBeInTheDocument();
    expect(screen.getByText(/DoKeep v1\.0\.0/)).toBeInTheDocument();
    expect(screen.getByText(/常见问题/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /去管理分类与图标/ }));
    expect(onJumpTab).toHaveBeenCalledWith('folders');

    await user.click(screen.getByRole('button', { name: /去配置模型与隐私/ }));
    expect(onJumpTab).toHaveBeenCalledWith('llm');
  });

  it('版本信息卡片置顶展示且无过时 v1.5.0 阶段预览文案，设置导览中「原站同步」位于「AI 助手」之后', () => {
    const { container } = render(<HelpCenterPanel appVersion="1.7.0" />);

    const panel = screen.getByTestId('help-center-panel');
    const firstSection = panel.querySelector(':scope > section');
    expect(firstSection).toHaveAttribute('data-testid', 'help-version-card');
    expect(firstSection).toHaveTextContent('DoKeep v1.7.0');
    expect(container.textContent).not.toContain('v1.5.0 阶段预览');

    const guideButtons = Array.from(
      panel.querySelectorAll('section')[2]?.querySelectorAll('button') ?? [],
    );
    const labels = guideButtons.map((btn) => btn.querySelector('div')?.textContent);
    expect(labels).toEqual([
      '通用设置',
      '阅读与收藏',
      'AI 助手',
      '原站同步',
      '自动整理规则',
      '数据与备份',
    ]);
  });

  it('手动点击「检查更新」支持发现新版直达下载、已是最新与失败兜底', async () => {
    const user = userEvent.setup();
    const checkMock = vi
      .fn()
      .mockResolvedValueOnce({
        status: 'update-available' as const,
        currentVersion: '1.7.0',
        latestVersion: '1.8.0',
        releaseUrl: 'https://github.com/explore258/linuxdo-keep/releases/tag/v1.8.0',
        chromeZipUrl:
          'https://github.com/explore258/linuxdo-keep/releases/download/v1.8.0/linuxdo-keep-1.8.0-chrome.zip',
        firefoxZipUrl:
          'https://github.com/explore258/linuxdo-keep/releases/download/v1.8.0/linuxdo-keep-1.8.0-firefox.zip',
        notesLines: ['新增可视化冲突恢复与 6 套护眼主题'],
      })
      .mockResolvedValueOnce({
        status: 'up-to-date' as const,
        currentVersion: '1.7.0',
        latestVersion: '1.7.0',
        releaseUrl: 'https://github.com/explore258/linuxdo-keep/releases/tag/v1.7.0',
      })
      .mockResolvedValueOnce({
        status: 'error' as const,
        currentVersion: '1.7.0',
        releaseUrl: 'https://github.com/explore258/linuxdo-keep/releases',
        error: '无法连接 GitHub Releases，请检查网络后重试或直接前往发布页。',
      });

    render(<HelpCenterPanel appVersion="1.7.0" onCheckUpdate={checkMock} />);

    // 未点击前绝不自动发起更新检查
    expect(checkMock).not.toHaveBeenCalled();

    // 1. 发现新版本
    await user.click(screen.getByTestId('help-check-update-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('help-update-status')).toHaveTextContent('发现新版本 v1.8.0');
    });
    expect(screen.getByTestId('help-update-download-primary')).toHaveAttribute(
      'href',
      'https://github.com/explore258/linuxdo-keep/releases/download/v1.8.0/linuxdo-keep-1.8.0-chrome.zip',
    );
    expect(screen.getByTestId('help-update-status')).toHaveTextContent('新增可视化冲突恢复');

    // 2. 已是最新
    await user.click(screen.getByTestId('help-check-update-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('help-update-status')).toHaveTextContent('当前已是最新版本');
    });

    // 3. 网络异常提示
    await user.click(screen.getByTestId('help-check-update-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('help-update-status')).toHaveTextContent(
        '无法连接 GitHub Releases',
      );
    });
  });

  it('传入 onReplayOnboarding 时展示「新手引导」重看按钮，并在快捷键速查包含鼠标后退侧键说明', async () => {
    const user = userEvent.setup();
    const onReplayOnboarding = vi.fn();

    const { rerender } = render(<HelpCenterPanel appVersion="1.8.0" />);
    expect(screen.queryByTestId('help-replay-onboarding-btn')).not.toBeInTheDocument();
    expect(screen.getByText('鼠标后退侧键')).toBeInTheDocument();
    expect(screen.getByText('侧边栏与窄屏阅读时快速返回收藏列表')).toBeInTheDocument();

    rerender(<HelpCenterPanel appVersion="1.8.0" onReplayOnboarding={onReplayOnboarding} />);
    const replayBtn = screen.getByTestId('help-replay-onboarding-btn');
    expect(replayBtn).toBeInTheDocument();
    expect(screen.getByTestId('help-version-card')).toContainElement(replayBtn);

    await user.click(replayBtn);
    expect(onReplayOnboarding).toHaveBeenCalledTimes(1);
  });
});
