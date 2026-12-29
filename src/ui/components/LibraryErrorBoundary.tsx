import { Component, type ReactNode } from 'react';
import { useNativeProgress } from '@/ui/hooks/useNativeProgress';

function RecoveryPanel({ retry }: { retry: () => void }) {
  const progress = useNativeProgress();
  return (
    <main className="grid h-screen place-items-center overflow-auto bg-[var(--bg-base)] p-4 text-[var(--text-primary)]">
      <section
        role="alert"
        className="max-w-md rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-sm"
      >
        <div className="mb-3 text-xs font-semibold text-[var(--accent-text)]">DoKeep</div>
        <h1 className="text-lg font-semibold">页面显示遇到问题</h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          后台任务独立运行。请先查看进度，避免重复导入。
        </p>
        {progress && progress.phase !== 'idle' && (
          <div className="my-4 rounded-lg bg-[var(--bg-canvas)] p-3 text-sm">
            <strong>{progress.running ? '当前任务' : '最近任务'}</strong>
            <p className="mt-1 break-words">{progress.message}</p>
            {progress.mode !== 'backfill' && (
              <p className="mt-1 text-xs">
                已检查 {progress.pagesFetched} 页 · 新增 {progress.importedCount} 篇
              </p>
            )}
          </div>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          <button
            type="button"
            onClick={retry}
            className="rounded-lg bg-[var(--accent)] px-3 py-2 text-[var(--accent-fg)]"
          >
            重试显示
          </button>
          <a
            href="options.html#import"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--accent-text)] underline"
          >
            查看导入与巡检
          </a>
        </div>
      </section>
    </main>
  );
}

export class LibraryErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? (
      <RecoveryPanel retry={() => this.setState({ failed: false })} />
    ) : (
      this.props.children
    );
  }
}
