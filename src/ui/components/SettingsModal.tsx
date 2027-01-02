import { useEffect, useRef } from 'react';
import type { AppSettings } from '@/types';
import { SettingsCenter, type SettingsTabKey } from './SettingsCenter';

export interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTabKey;
  initialSection?: 'conflicts';
  sectionRequestNonce?: number;
  onClose: () => void;
  onSettingsSaved?: (next: AppSettings) => void;
  onReplayOnboarding?: () => void;
}

export function SettingsModal({
  open,
  initialTab = 'general',
  initialSection,
  sectionRequestNonce,
  onClose,
  onSettingsSaved,
  onReplayOnboarding,
}: SettingsModalProps) {
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const requestCloseRef = useRef<(() => void) | null>(null);

  const handleRequestClose = () => {
    if (requestCloseRef.current) {
      requestCloseRef.current();
    } else {
      onClose();
    }
  };

  if (open && !wasOpenRef.current && typeof document !== 'undefined') {
    prevFocusRef.current = document.activeElement as HTMLElement | null;
  }

  useEffect(() => {
    if (!open && wasOpenRef.current) {
      const prev = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prev?.isConnected) {
        prev.focus();
      }
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (requestCloseRef.current) {
          requestCloseRef.current();
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      data-testid="settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label="DoKeep 设置与管理"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5"
    >
      <button
        type="button"
        aria-label="关闭设置弹窗遮罩"
        onClick={handleRequestClose}
        className="fixed inset-0 bg-slate-950/60 backdrop-blur-[2px]"
      />
      <div className="relative z-10 flex h-[88vh] max-h-[820px] w-full max-w-[1070px] flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl">
        <SettingsCenter
          mode="modal"
          initialTab={initialTab}
          initialSection={initialSection}
          sectionRequestNonce={sectionRequestNonce}
          onClose={onClose}
          requestCloseRef={requestCloseRef}
          onSettingsSaved={onSettingsSaved}
          onReplayOnboarding={onReplayOnboarding}
        />
      </div>
    </div>
  );
}
