import { AlertCircle, CheckCircle2, History, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  decodeSnapshotStructure,
  decompressTextWithLimit,
  SNAPSHOT_LIMITS,
} from '@/core/db/snapshot-codec';
import {
  restoreSnapshotFromHistory,
  type SnapshotUpdateCandidate,
} from '@/core/db/snapshot-update';
import { sendMessage } from '@/core/messaging/protocol';
import type { BookmarkRecord, SnapshotHistoryRecord } from '@/types';
import { MarkdownRenderer } from '@/ui/components/MarkdownRenderer';

export interface SnapshotUpdateModalProps {
  open: boolean;
  floors: BookmarkRecord[];
  initialFloorId: string;
  hideImages: boolean;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onApplied: (bookmarkId: string) => void;
}

const DIFF_KIND_LABEL: Record<SnapshotUpdateCandidate['diffKind'], string> = {
  'new-snapshot': '首次获取完整正文',
  unchanged: '已是最新（内容与结构无变化）',
  'content-changed': '正文内容有改动',
  'structure-repaired': '正文相同，复杂结构已修复',
  'content-and-structure': '正文改动且复杂结构已修复',
};

function useDialogFocusTrap(
  open: boolean,
  dialogRef: React.RefObject<HTMLDivElement | null>,
  onClose: () => void,
  returnFocusRef?: React.RefObject<HTMLElement | null>,
) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    const el = dialogRef.current;
    const getFocusable = () =>
      el
        ? Array.from(
            el.querySelectorAll<HTMLElement>(
              'button:not([disabled]), [href], select:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          )
        : [];
    getFocusable()[0]?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab') {
        const items = getFocusable();
        if (items.length === 0) return;
        const firstEl = items[0]!;
        const lastEl = items[items.length - 1]!;
        if (e.shiftKey && document.activeElement === firstEl) {
          e.preventDefault();
          lastEl.focus();
        } else if (!e.shiftKey && document.activeElement === lastEl) {
          e.preventDefault();
          firstEl.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      const fallback = returnFocusRef?.current;
      if (fallback && document.contains(fallback)) {
        fallback.focus();
      } else if (prevFocus && document.contains(prevFocus)) {
        prevFocus.focus();
      }
    };
  }, [open, dialogRef, returnFocusRef]);
}

export function SnapshotUpdateModal({
  open,
  floors,
  initialFloorId,
  hideImages,
  returnFocusRef,
  onClose,
  onApplied,
}: SnapshotUpdateModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const checkSeqRef = useRef(0);
  const activeReqIdRef = useRef<string | null>(null);
  const autoCheckedKeyRef = useRef<string | null>(null);
  const cancelActiveRequest = useCallback(() => {
    const reqId = activeReqIdRef.current;
    if (!reqId) return;
    activeReqIdRef.current = null;
    void sendMessage('cancelFloorSnapshotUpdate', { requestId: reqId }).catch(() => undefined);
  }, []);
  const [selectedFloorId, setSelectedFloorId] = useState(initialFloorId);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [candidate, setCandidate] = useState<SnapshotUpdateCandidate | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'diff' | 'preview'>('diff');

  // 打开/关闭/切换初始楼层时立即自增序列号并中止在途后台请求
  useEffect(() => {
    checkSeqRef.current += 1;
    cancelActiveRequest();
    if (open) {
      setSelectedFloorId(initialFloorId);
      setCandidate(null);
      setErrorMsg(null);
      setChecking(false);
      setApplying(false);
      setViewMode('diff');
    } else {
      autoCheckedKeyRef.current = null;
    }
  }, [open, initialFloorId, cancelActiveRequest]);

  const runCheckForFloor = useCallback(
    async (reqFloorId: string) => {
      const reqId = ++checkSeqRef.current;
      const remoteReqId = `${Date.now()}-${reqId}-${Math.random().toString(36).slice(2, 8)}`;
      cancelActiveRequest();
      activeReqIdRef.current = remoteReqId;
      setChecking(true);
      setErrorMsg(null);
      setCandidate(null);
      try {
        const res = await sendMessage('checkFloorSnapshotUpdate', {
          bookmarkId: reqFloorId,
          requestId: remoteReqId,
        });
        if (reqId !== checkSeqRef.current) return;
        if (!res.ok) {
          setErrorMsg(res.message);
          return;
        }
        if (res.candidate.bookmarkId !== reqFloorId) {
          setErrorMsg('返回候选与目标楼层不一致，已拒绝展示');
          return;
        }
        setCandidate(res.candidate);
      } catch (err) {
        if (reqId !== checkSeqRef.current) return;
        setErrorMsg(`检查失败：${(err as Error).message || '未知错误'}`);
      } finally {
        if (activeReqIdRef.current === remoteReqId) {
          activeReqIdRef.current = null;
        }
        if (reqId === checkSeqRef.current) {
          setChecking(false);
        }
      }
    },
    [cancelActiveRequest],
  );

  // 仅一篇收藏时点「更新快照」直接进入检查和预览；多楼层仍保留选择并等待用户点击
  const singleFloorId = floors.length === 1 ? (floors[0]?.id ?? null) : null;
  useEffect(() => {
    if (!open || !singleFloorId) return;
    if (autoCheckedKeyRef.current === singleFloorId) return;
    autoCheckedKeyRef.current = singleFloorId;
    void runCheckForFloor(singleFloorId);
  }, [open, singleFloorId, runCheckForFloor]);

  useDialogFocusTrap(open, dialogRef, onClose, returnFocusRef);

  if (!open) return null;
  const targetFloor = floors.find((f) => f.id === selectedFloorId) ?? floors[0];
  if (!targetFloor) return null;

  const handleFloorChange = (nextId: string) => {
    // 切换楼层立即作废并中止旧楼层的在途检查请求
    checkSeqRef.current += 1;
    cancelActiveRequest();
    setSelectedFloorId(nextId);
    setChecking(false);
    setCandidate(null);
    setErrorMsg(null);
    setViewMode('diff');
  };

  const handleCheck = async () => {
    await runCheckForFloor(targetFloor.id);
  };

  const handleApply = async () => {
    if (!candidate || candidate.diffKind === 'unchanged' || applying) return;
    if (candidate.bookmarkId !== targetFloor.id) {
      setErrorMsg('候选与当前选中楼层不一致，请重新检查');
      return;
    }
    setApplying(true);
    setErrorMsg(null);
    try {
      const res = await sendMessage('applyFloorSnapshotUpdate', { candidate });
      if (!res.ok) {
        setErrorMsg(res.detail);
        return;
      }
      onApplied(candidate.bookmarkId);
      onClose();
    } catch (err) {
      setErrorMsg(`采用失败：${(err as Error).message || '未知错误'}`);
    } finally {
      setApplying(false);
    }
  };

  const floorLabel = targetFloor.postNumber > 1 ? `#${targetFloor.postNumber} 楼` : '主楼 (#1)';
  const validCandidate = candidate && candidate.bookmarkId === targetFloor.id ? candidate : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 md:p-6"
      data-testid="snapshot-update-backdrop"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="snapshot-update-title"
        data-testid="snapshot-update-dialog"
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-3">
          <div className="min-w-0">
            <h2 id="snapshot-update-title" className="text-base font-semibold">
              更新离线快照
            </h2>
            <p className="truncate text-xs text-[var(--text-secondary)]">
              {targetFloor.title} · {floorLabel}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭更新快照对话框"
            className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-2.5 text-xs">
          {floors.length > 1 && (
            <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
              <span>目标楼层</span>
              <select
                data-testid="snapshot-update-floor-select"
                value={targetFloor.id}
                onChange={(e) => handleFloorChange(e.target.value)}
                className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-[var(--text-primary)]"
              >
                {floors.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.postNumber > 1 ? `#${f.postNumber} 楼` : '主楼 (#1)'}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            data-testid="snapshot-update-check-btn"
            disabled={checking || applying}
            onClick={() => void handleCheck()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
            {checking ? '正在检查原帖…' : '检查并预览'}
          </button>
          <a
            href={targetFloor.url}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-auto text-[var(--accent-text)] hover:underline"
          >
            查看原帖
          </a>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-elevated)] p-4 text-sm">
          {errorMsg && (
            <div
              data-testid="snapshot-update-error"
              className="mb-3 flex items-start gap-2 rounded-lg border border-[var(--warning-text)]/30 bg-[var(--warning-soft)] p-3 text-xs text-[var(--warning-text)]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {!validCandidate && !errorMsg && !checking && (
            <p className="py-8 text-center text-xs text-[var(--text-secondary)]">
              点击「检查并预览」后才会访问原帖并读取 {floorLabel}
              。在确认「采用新版」前，原有正文与历史均不会改动。
            </p>
          )}

          {validCandidate && (
            <div className="space-y-3" data-testid="snapshot-update-result">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-[var(--accent-text)]" />
                  <span className="font-medium">{DIFF_KIND_LABEL[validCandidate.diffKind]}</span>
                  {validCandidate.diffKind !== 'unchanged' && (
                    <span className="text-[var(--text-secondary)]">
                      +{validCandidate.addedLines} / -{validCandidate.removedLines} 行
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setViewMode('diff')}
                    className={`rounded px-2 py-1 ${viewMode === 'diff' ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'}`}
                  >
                    差异对照
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('preview')}
                    className={`rounded px-2 py-1 ${viewMode === 'preview' ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'}`}
                  >
                    完整候选预览
                  </button>
                </div>
              </div>

              {validCandidate.warnings.length > 0 && (
                <div className="rounded-lg border border-[var(--warning-text)]/30 bg-[var(--warning-soft)] p-2.5 text-xs text-[var(--warning-text)]">
                  解析提示：{validCandidate.warnings.join('；')}
                </div>
              )}

              {validCandidate.diffKind === 'unchanged' ? (
                <p className="py-6 text-center text-xs text-[var(--text-secondary)]">
                  当前快照与原帖内容和结构完全一致，无需写入或增加历史版本。
                </p>
              ) : viewMode === 'diff' ? (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                    <div className="mb-2 text-xs font-medium text-[var(--text-secondary)]">
                      现有差异（删除/保留）
                    </div>
                    <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">
                      {validCandidate.diffLines.length > 0
                        ? (() => {
                            const nodes: React.ReactNode[] = [];
                            let seq = 0;
                            for (const l of validCandidate.diffLines) {
                              if (l.kind === 'add') continue;
                              seq++;
                              nodes.push(
                                <div
                                  key={`old-${l.kind}-${seq}-${l.text.slice(0, 8)}`}
                                  className={
                                    l.kind === 'remove'
                                      ? 'bg-[var(--danger-soft)] text-[var(--danger-text)]'
                                      : 'text-[var(--text-secondary)]'
                                  }
                                >
                                  {l.kind === 'remove' ? '- ' : '  '}
                                  {l.text}
                                </div>,
                              );
                            }
                            return nodes;
                          })()
                        : '正文文字无变化（仅复杂结构修复）'}
                    </pre>
                  </div>
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                    <div className="mb-2 text-xs font-medium text-[var(--text-secondary)]">
                      新版候选（新增/保留）
                    </div>
                    <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">
                      {validCandidate.diffLines.length > 0
                        ? (() => {
                            const nodes: React.ReactNode[] = [];
                            let seq = 0;
                            for (const l of validCandidate.diffLines) {
                              if (l.kind === 'remove') continue;
                              seq++;
                              nodes.push(
                                <div
                                  key={`new-${l.kind}-${seq}-${l.text.slice(0, 8)}`}
                                  className={
                                    l.kind === 'add'
                                      ? 'bg-[var(--emerald-soft)] text-[var(--emerald-text)]'
                                      : 'text-[var(--text-secondary)]'
                                  }
                                >
                                  {l.kind === 'add' ? '+ ' : '  '}
                                  {l.text}
                                </div>,
                              );
                            }
                            return nodes;
                          })()
                        : '正文文字无变化（可点击“完整候选预览”查看修复后的表格结构）'}
                    </pre>
                  </div>
                  {validCandidate.diffTruncated && (
                    <p className="text-xs text-[var(--text-secondary)] md:col-span-2">
                      差异过长已折叠显示前 240 行；可切换「完整候选预览」查看全部内容。
                    </p>
                  )}
                </div>
              ) : (
                <div className="max-h-96 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                  <MarkdownRenderer
                    markdown={validCandidate.markdown}
                    structuredBlocks={validCandidate.structuredBlocks}
                    hideImages={hideImages}
                    idPrefix="update-preview"
                  />
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3 text-xs">
          <button
            type="button"
            data-testid="snapshot-update-keep-btn"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
          >
            保留旧版
          </button>
          {validCandidate && validCandidate.diffKind !== 'unchanged' && (
            <button
              type="button"
              data-testid="snapshot-update-apply-btn"
              disabled={applying}
              onClick={() => void handleApply()}
              className="rounded-lg bg-[var(--accent)] px-3 py-1.5 font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {applying ? '正在采用…' : '采用新版'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export interface SnapshotRestoreModalProps {
  open: boolean;
  bookmark: BookmarkRecord | null;
  currentRevision: number;
  history: SnapshotHistoryRecord | null;
  hideImages?: boolean;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onRestored: (bookmarkId: string) => void;
}

export function SnapshotRestoreModal({
  open,
  bookmark,
  currentRevision,
  history,
  hideImages = true,
  returnFocusRef,
  onClose,
  onRestored,
}: SnapshotRestoreModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previewMd, setPreviewMd] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewBlocks, setPreviewBlocks] = useState<
    import('@/core/discourse/content-model').StructuredBlock[] | undefined
  >(undefined);

  useEffect(() => {
    if (!open || !history) {
      setPreviewMd(null);
      setPreviewError(null);
      setPreviewBlocks(undefined);
      return;
    }
    setErrorMsg(null);
    setRestoring(false);
    setPreviewError(null);
    let alive = true;
    const isLegacy =
      history.parserVersion === undefined &&
      !history.structureCompressed &&
      history.revision === undefined;
    void (async () => {
      try {
        const md = await decompressTextWithLimit(
          history.compressed,
          isLegacy ? SNAPSHOT_LIMITS.maxLegacyMarkdownReadBytes : SNAPSHOT_LIMITS.maxMarkdownBytes,
        );
        let blocks: import('@/core/discourse/content-model').StructuredBlock[] | undefined;
        if (history.structureCompressed && history.structureCompressed.byteLength > 0) {
          const decoded = await decodeSnapshotStructure(history.structureCompressed);
          if (!decoded.ok) {
            if (alive) setPreviewError(`上一版附加结构损坏：${decoded.detail}`);
          } else {
            blocks = decoded.blocks;
          }
        }
        if (alive) {
          setPreviewMd(md);
          setPreviewBlocks(blocks);
        }
      } catch (err) {
        if (alive) {
          setPreviewMd(null);
          setPreviewError(`上一版历史正文损坏或超限：${(err as Error).message || '解压失败'}`);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [open, history]);

  useDialogFocusTrap(open, dialogRef, onClose, returnFocusRef);

  if (!open || !bookmark || !history) return null;

  const handleConfirm = async () => {
    if (restoring) return;
    setRestoring(true);
    setErrorMsg(null);
    try {
      const res = await restoreSnapshotFromHistory(
        bookmark.id,
        currentRevision,
        history.archivedAt,
      );
      if (!res.ok) {
        setErrorMsg(res.detail);
        return;
      }
      onRestored(bookmark.id);
      onClose();
    } catch (err) {
      setErrorMsg(`恢复失败：${(err as Error).message || '未知错误'}`);
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3"
      data-testid="snapshot-restore-backdrop"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="snapshot-restore-title"
        data-testid="snapshot-restore-dialog"
        className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-4 text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
      >
        <div className="mb-2 flex items-center gap-2">
          <History className="h-4 w-4 text-[var(--accent-text)]" />
          <h2 id="snapshot-restore-title" className="text-base font-semibold">
            恢复上一版快照
          </h2>
        </div>
        <p className="mb-2 text-xs text-[var(--text-secondary)]">
          目标楼层：{bookmark.title}（
          {bookmark.postNumber > 1 ? `#${bookmark.postNumber} 楼` : '主楼 (#1)'}）
        </p>
        <p className="mb-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs text-[var(--text-secondary)]">
          将恢复至保存于 {new Date(history.capturedAt).toLocaleString('zh-CN')} 的本机上一版（约{' '}
          {history.rawCharCount} 字符）。本次恢复会记为新的保存事件，后续较旧备份不会逆转恢复结果。
        </p>
        {previewError && (
          <div className="mb-3 rounded-lg border border-[var(--danger-text)]/30 bg-[var(--danger-soft)] p-2.5 text-xs text-[var(--danger-text)]">
            {previewError}
          </div>
        )}
        {previewMd !== null && (
          <div
            data-testid="snapshot-restore-preview"
            className="mb-3 max-h-56 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs"
          >
            <MarkdownRenderer
              markdown={previewMd}
              structuredBlocks={previewBlocks}
              hideImages={hideImages}
              compact
              idPrefix="restore-preview"
            />
          </div>
        )}
        {errorMsg && (
          <div className="mb-3 rounded-lg border border-[var(--warning-text)]/30 bg-[var(--warning-soft)] p-2.5 text-xs text-[var(--warning-text)]">
            {errorMsg}
          </div>
        )}
        <div className="flex justify-end gap-2 text-xs">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="snapshot-restore-confirm-btn"
            disabled={restoring || Boolean(previewError)}
            onClick={() => void handleConfirm()}
            className="rounded-lg bg-[var(--accent)] px-3 py-1.5 font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            {restoring ? '正在恢复…' : '确认恢复'}
          </button>
        </div>
      </div>
    </div>
  );
}
