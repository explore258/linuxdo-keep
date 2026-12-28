import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { HelpCenterPanel } from '@/ui/components/HelpCenterPanel';

describe('HelpCenterPanel 设置中心使用帮助', () => {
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
});
