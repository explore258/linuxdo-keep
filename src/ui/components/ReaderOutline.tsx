import {
  ArrowUpToLine,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  X,
} from 'lucide-react';
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/ui/lib/utils';

export interface OutlineEntry {
  id: string;
  level: number;
  text: string;
  floorLabel?: string;
}

export interface OutlineTreeNode extends OutlineEntry {
  children: OutlineTreeNode[];
}

/** 按实际标题级别构建层级树，保留文档出现顺序 */
export function buildOutlineTree(entries: OutlineEntry[]): OutlineTreeNode[] {
  const roots: OutlineTreeNode[] = [];
  const stack: OutlineTreeNode[] = [];

  for (const entry of entries) {
    const node: OutlineTreeNode = { ...entry, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.level >= node.level) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push(node);
  }

  return roots;
}

function collectParentIds(nodes: OutlineTreeNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.children.length > 0) {
      out.push(node.id);
      collectParentIds(node.children, out);
    }
  }
  return out;
}

export interface ReaderOutlineProps {
  open: boolean;
  mode: 'docked' | 'overlay';
  entries: OutlineEntry[];
  activeId: string | null;
  triggerRef?: RefObject<HTMLElement | null>;
  onJump: (id: string) => void;
  onScrollTop: () => void;
  onClose: () => void;
}

export function ReaderOutline({
  open,
  mode,
  entries,
  activeId,
  triggerRef,
  onJump,
  onScrollTop,
  onClose,
}: ReaderOutlineProps) {
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const panelRef = useRef<HTMLDivElement>(null);

  const tree = useMemo(() => buildOutlineTree(entries), [entries]);
  const parentIds = useMemo(() => collectParentIds(tree), [tree]);
  const allCollapsed = parentIds.length > 0 && parentIds.every((id) => collapsedIds.has(id));

  // 切换文章或标题列表变化时清空折叠记忆
  const entriesSig = useMemo(() => entries.map((e) => e.id).join('|'), [entries]);
  useEffect(() => {
    void entriesSig;
    setCollapsedIds(new Set());
  }, [entriesSig]);

  // 覆盖抽屉模式：支持 Esc 优先关闭并归还焦点到目录按钮
  useEffect(() => {
    if (!open || mode !== 'overlay') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        triggerRef?.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, mode, onClose, triggerRef]);

  if (!open || entries.length === 0) return null;

  const toggleNode = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (allCollapsed) {
      setCollapsedIds(new Set());
    } else {
      setCollapsedIds(new Set(parentIds));
    }
  };

  const renderNodes = (nodes: OutlineTreeNode[], depth = 0) =>
    nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isCollapsed = collapsedIds.has(node.id);
      const isActive = activeId === node.id;

      return (
        <div key={node.id} className="select-none">
          <div
            className={cn(
              'flex items-center gap-0.5 rounded-md transition-colors duration-120',
              depth > 0 && 'ml-3 border-l border-[var(--border-subtle)] pl-1.5',
              isActive
                ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
            )}
          >
            {hasChildren ? (
              <button
                type="button"
                data-testid={`outline-toggle-${node.id}`}
                aria-label={isCollapsed ? `展开 ${node.text}` : `折叠 ${node.text}`}
                aria-expanded={!isCollapsed}
                onClick={() => toggleNode(node.id)}
                className="inline-flex h-7 w-6 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {isCollapsed ? (
                  <ChevronRight className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            ) : (
              <span aria-hidden="true" className="w-2 shrink-0" />
            )}
            <button
              type="button"
              data-testid="outline-item-btn"
              data-heading-id={node.id}
              aria-current={isActive ? 'location' : undefined}
              title={node.floorLabel ? `${node.floorLabel} · ${node.text}` : node.text}
              onClick={() => {
                onJump(node.id);
                if (mode === 'overlay') {
                  onClose();
                }
              }}
              className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pr-2 text-left text-[12.5px] leading-snug cursor-pointer"
            >
              <span className="min-w-0 flex-1 truncate">{node.text}</span>
              {node.floorLabel && (
                <span className="shrink-0 rounded bg-[var(--bg-control)] px-1 py-0.2 text-[10px] text-[var(--text-muted)]">
                  {node.floorLabel}
                </span>
              )}
            </button>
          </div>

          {hasChildren && !isCollapsed && (
            <div className="mt-0.5 space-y-0.5">{renderNodes(node.children, depth + 1)}</div>
          )}
        </div>
      );
    });

  const panelBody = (
    <div
      ref={panelRef}
      data-testid="reader-toc-panel"
      data-outline-mode={mode}
      className={cn(
        'flex h-full w-[256px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs',
        mode === 'overlay' && 'shadow-[var(--shadow-popover)]',
      )}
    >
      <div className="flex items-center justify-between gap-1 border-b border-[var(--border-subtle)] px-3 py-2.5">
        <span className="font-semibold text-[var(--text-primary)]">
          大纲 <span className="font-normal text-[var(--text-muted)]">({entries.length})</span>
        </span>
        <div className="flex items-center gap-0.5">
          {parentIds.length > 0 && (
            <button
              type="button"
              data-testid="outline-toggle-all-btn"
              aria-label={allCollapsed ? '全部展开大纲' : '全部折叠大纲'}
              title={allCollapsed ? '全部展开' : '全部折叠'}
              onClick={toggleAll}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              {allCollapsed ? (
                <ChevronsUpDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronsDownUp className="h-3.5 w-3.5" />
              )}
            </button>
          )}
          <button
            type="button"
            data-testid="outline-scroll-top-btn"
            aria-label="回到文首"
            title="回到文首"
            onClick={() => {
              onScrollTop();
              if (mode === 'overlay') onClose();
            }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <ArrowUpToLine className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="outline-close-btn"
            aria-label="关闭目录"
            title="关闭大纲"
            onClick={() => {
              onClose();
              if (mode === 'overlay') triggerRef?.current?.focus();
            }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <nav
        aria-label="文章分级大纲"
        className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 py-2.5"
      >
        {renderNodes(tree)}
      </nav>
    </div>
  );

  if (mode === 'overlay') {
    return (
      <div className="absolute inset-0 z-30 flex justify-end">
        <button
          type="button"
          tabIndex={-1}
          aria-label="关闭大纲遮罩"
          onClick={() => {
            onClose();
            triggerRef?.current?.focus();
          }}
          className="flex-1 bg-slate-950/35 backdrop-blur-[1px]"
        />
        {panelBody}
      </div>
    );
  }

  return panelBody;
}
