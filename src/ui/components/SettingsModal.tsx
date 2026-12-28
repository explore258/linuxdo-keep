import { useEffect } from 'react';
import type { AppSettings } from '@/types';
import { SettingsCenter, type SettingsTabKey } from './SettingsCenter';

export interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTabKey;
  onClose: () => void;
  onSettingsSaved?: (next: AppSettings) => void;
}

export function SettingsModal({
  open,
  initialTab = 'review',
  onClose,
  onSettingsSaved,
}: SettingsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      data-testid="settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label="DoKeep 设置与管理"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
    >
      <button
        type="button"
        aria-label="关闭设置弹窗遮罩"
        onClick={onClose}
        className="fixed inset-0 bg-slate-950/55 backdrop-blur-[2px]"
      />
      <div className="relative z-10 flex h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl">
        <SettingsCenter
          mode="modal"
          initialTab={initialTab}
          onClose={onClose}
          onSettingsSaved={onSettingsSaved}
        />
      </div>
    </div>
  );
}
