// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SyncStatusPill } from '@/ui/components/SyncStatusPill';

describe('SyncStatusPill 极简云同步状态胶囊', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('provider 为 none 时返回 null，实现未开启云同步零干扰与零占位', () => {
    const { container } = render(
      <SyncStatusPill
        provider="none"
        status="error"
        lastError="should not render"
        openConflictCount={3}
        onTriggerSync={vi.fn()}
        onOpenSyncSettings={vi.fn()}
      />,
    );

    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('sync-status-pill')).not.toBeInTheDocument();
  });

  it('syncing 状态展示旋转图标与「同步中」且禁止重复触发点击', () => {
    const onTriggerSync = vi.fn();
    const onOpenSyncSettings = vi.fn();

    render(
      <SyncStatusPill
        provider="webdav"
        status="syncing"
        openConflictCount={2}
        onTriggerSync={onTriggerSync}
        onOpenSyncSettings={onOpenSyncSettings}
      />,
    );

    const pill = screen.getByTestId('sync-status-pill');
    expect(pill).toHaveAttribute('data-sync-status', 'syncing');
    expect(pill).toHaveAttribute('aria-busy', 'true');
    expect(pill).toBeDisabled();
    expect(pill).toHaveTextContent('同步中');
    expect(pill.querySelector('.animate-spin')).toBeInTheDocument();

    fireEvent.click(pill);
    expect(onTriggerSync).not.toHaveBeenCalled();
    expect(onOpenSyncSettings).not.toHaveBeenCalled();
  });

  it('conflict 状态（含 openConflictCount > 0 自动提升）点击直达冲突恢复与同步配置', () => {
    const onTriggerSync = vi.fn();
    const onOpenSyncSettings = vi.fn();

    const { rerender } = render(
      <SyncStatusPill
        provider="webdav"
        status="synced"
        openConflictCount={4}
        onTriggerSync={onTriggerSync}
        onOpenSyncSettings={onOpenSyncSettings}
      />,
    );

    const pill = screen.getByTestId('sync-status-pill');
    expect(pill).toHaveAttribute('data-sync-status', 'conflict');
    expect(pill).toHaveTextContent('4 项冲突');
    expect(pill.getAttribute('title')).toContain('4 项');

    fireEvent.click(pill);
    expect(onOpenSyncSettings).toHaveBeenCalledTimes(1);
    expect(onTriggerSync).not.toHaveBeenCalled();

    // 显式 conflict 但未传冲突数时退化为「存在冲突」
    rerender(
      <SyncStatusPill
        provider="gist"
        status="conflict"
        onTriggerSync={onTriggerSync}
        onOpenSyncSettings={onOpenSyncSettings}
      />,
    );
    expect(screen.getByTestId('sync-status-pill')).toHaveTextContent('存在冲突');
  });

  it('error 与 offline 状态在悬停提示展示 lastError，点击触发重试', () => {
    const onTriggerSync = vi.fn();
    const onOpenSyncSettings = vi.fn();

    const { rerender } = render(
      <SyncStatusPill
        provider="webdav"
        status="error"
        lastError="HTTP 401 应用专用密码无效"
        onTriggerSync={onTriggerSync}
        onOpenSyncSettings={onOpenSyncSettings}
      />,
    );

    const errorPill = screen.getByTestId('sync-status-pill');
    expect(errorPill).toHaveAttribute('data-sync-status', 'error');
    expect(errorPill).toHaveTextContent('同步失败');
    expect(errorPill.getAttribute('title')).toContain('HTTP 401 应用专用密码无效');
    expect(errorPill.getAttribute('title')).toContain('点击重试');

    fireEvent.click(errorPill);
    expect(onTriggerSync).toHaveBeenCalledTimes(1);
    expect(onOpenSyncSettings).not.toHaveBeenCalled();

    rerender(
      <SyncStatusPill
        provider="gist"
        status="offline"
        lastError="网络连接中断"
        onTriggerSync={onTriggerSync}
        onOpenSyncSettings={onOpenSyncSettings}
      />,
    );

    const offlinePill = screen.getByTestId('sync-status-pill');
    expect(offlinePill).toHaveAttribute('data-sync-status', 'offline');
    expect(offlinePill).toHaveTextContent('离线待传');
    expect(offlinePill.getAttribute('title')).toContain('网络连接中断');

    fireEvent.click(offlinePill);
    expect(onTriggerSync).toHaveBeenCalledTimes(2);
  });

  it('pending 状态展示「待同步」与自动推送提示，点击立即同步', () => {
    const onTriggerSync = vi.fn();

    render(
      <SyncStatusPill
        provider="webdav"
        autoSyncEnabled
        status="pending"
        onTriggerSync={onTriggerSync}
        onOpenSyncSettings={vi.fn()}
      />,
    );

    const pill = screen.getByTestId('sync-status-pill');
    expect(pill).toHaveAttribute('data-sync-status', 'pending');
    expect(pill).toHaveTextContent('待同步');
    expect(pill.getAttribute('title')).toContain('即将自动推送');
    expect(pill.getAttribute('title')).toContain('点击立即同步');

    fireEvent.click(pill);
    expect(onTriggerSync).toHaveBeenCalledTimes(1);
  });

  it('synced / idle 状态展示相对时间与完整时间悬停提示，点击立即同步', () => {
    vi.useFakeTimers();
    const now = new Date('2027-01-02T10:00:00Z').getTime();
    vi.setSystemTime(now);
    const twoMinutesAgo = now - 2 * 60 * 1000;
    const onTriggerSync = vi.fn();
    const onOpenSyncSettings = vi.fn();

    const { rerender } = render(
      <SyncStatusPill
        provider="webdav"
        autoSyncEnabled
        status="synced"
        lastSuccessAt={twoMinutesAgo}
        onTriggerSync={onTriggerSync}
        onOpenSyncSettings={onOpenSyncSettings}
      />,
    );

    const pill = screen.getByTestId('sync-status-pill');
    expect(pill).toHaveAttribute('data-sync-status', 'synced');
    expect(pill).toHaveAttribute('data-compact', 'false');
    expect(pill).toHaveTextContent('已同步 · 2 分钟前');
    expect(pill).toHaveTextContent('WebDAV');
    expect(pill.getAttribute('title')).toContain(new Date(twoMinutesAgo).toLocaleString('zh-CN'));
    expect(pill.getAttribute('title')).toContain('点击立即同步');

    fireEvent.click(pill);
    expect(onTriggerSync).toHaveBeenCalledTimes(1);

    // 非紧凑模式提供右侧设置快捷图标
    fireEvent.click(screen.getByTestId('sync-status-settings-btn'));
    expect(onOpenSyncSettings).toHaveBeenCalledTimes(1);

    // idle 无历史同步时间时平滑展示「已同步」
    rerender(
      <SyncStatusPill
        provider="gist"
        status="idle"
        onTriggerSync={onTriggerSync}
        onOpenSyncSettings={onOpenSyncSettings}
      />,
    );
    expect(screen.getByTestId('sync-status-pill')).toHaveAttribute('data-sync-status', 'idle');
    expect(screen.getByTestId('sync-status-pill')).toHaveTextContent('已同步');
    expect(screen.getByTestId('sync-status-pill')).toHaveTextContent('Gist');
  });

  it('compact 模式适配侧边栏超窄底栏，精简显示相对时间且隐藏多余配置按钮', () => {
    vi.useFakeTimers();
    const now = new Date('2027-01-02T10:00:00Z').getTime();
    vi.setSystemTime(now);
    const fiveMinutesAgo = now - 5 * 60 * 1000;
    const onTriggerSync = vi.fn();

    render(
      <SyncStatusPill
        provider="gist"
        status="synced"
        lastSuccessAt={fiveMinutesAgo}
        compact
        onTriggerSync={onTriggerSync}
        onOpenSyncSettings={vi.fn()}
      />,
    );

    const pill = screen.getByTestId('sync-status-pill');
    expect(pill).toHaveAttribute('data-compact', 'true');
    expect(pill).toHaveTextContent('5 分钟前');
    expect(screen.queryByTestId('sync-status-settings-btn')).not.toBeInTheDocument();

    fireEvent.click(pill);
    expect(onTriggerSync).toHaveBeenCalledTimes(1);
  });

  it('存在冲突且传入 onOpenConflicts 时，点击冲突胶囊直达冲突恢复区而非普通设置顶部', () => {
    const onOpenSyncSettings = vi.fn();
    const onOpenConflicts = vi.fn();

    render(
      <SyncStatusPill
        provider="webdav"
        status="conflict"
        openConflictCount={2}
        onTriggerSync={vi.fn()}
        onOpenSyncSettings={onOpenSyncSettings}
        onOpenConflicts={onOpenConflicts}
      />,
    );

    fireEvent.click(screen.getByTestId('sync-status-pill'));
    expect(onOpenConflicts).toHaveBeenCalledTimes(1);
    expect(onOpenSyncSettings).not.toHaveBeenCalled();

    // 右侧齿轮图标仍打开普通同步设置
    fireEvent.click(screen.getByTestId('sync-status-settings-btn'));
    expect(onOpenSyncSettings).toHaveBeenCalledTimes(1);
  });
});
