import { Clock, Trash2, X } from 'lucide-react';
import type { MouseEvent } from 'react';
import { cn } from '@/ui/lib/utils';

export interface SearchAssistChip {
  id: string;
  label: string;
  token: string;
  /** true 表示需要紧跟用户输入的参数（如 `#`、`@`），不自动切换移除 */
  isPrefix?: boolean;
  description: string;
}

export const SEARCH_ASSIST_CHIPS: SearchAssistChip[] = [
  { id: 'tag', label: '#标签', token: '#', isPrefix: true, description: '按标签筛选，如 #图床' },
  {
    id: 'author',
    label: '@作者',
    token: '@',
    isPrefix: true,
    description: '按作者筛选，如 @alice',
  },
  { id: 'has-note', label: '有批注', token: 'has:note', description: '仅看写过个人批注的收藏' },
  { id: 'is-unread', label: '仅未读', token: 'is:unread', description: '仅看未读收藏' },
  { id: 'is-starred', label: '仅星标', token: 'is:starred', description: '仅看星标精选' },
  { id: 'is-404', label: '404 已删', token: 'is:404', description: '仅看原帖 404 已删记录' },
  { id: 'in-body', label: '搜正文', token: 'in:body', description: '在离线正文快照中检索' },
];

export interface SearchAssistBarProps {
  /** 当前搜索框文本，用于判断筛选芯片激活状态 */
  query?: string;
  /** 最近搜索历史记录（最多 8 条） */
  history?: string[];
  /** 点击筛选芯片时回调，传入对应语法片段 */
  onInsertToken: (token: string) => void;
  /** 点击历史记录条目一键回填 */
  onSelectHistory?: (term: string) => void;
  /** 删除单条历史记录 */
  onRemoveHistory?: (term: string) => void;
  /** 清空全部搜索历史 */
  onClearHistory?: () => void;
  /** 紧凑布局模式 */
  compact?: boolean;
  className?: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isTokenActive(query: string, chip: SearchAssistChip): boolean {
  if (!query.trim()) return false;
  if (chip.isPrefix) {
    const pattern = new RegExp(`(?:^|\\s)${escapeRegExp(chip.token)}\\S*`, 'i');
    return pattern.test(query);
  }
  const pattern = new RegExp(`(?:^|\\s)${escapeRegExp(chip.token)}(?=\\s|$)`, 'i');
  return pattern.test(query);
}

/**
 * 将筛选芯片语法 token 智能插入或切换进当前查询串：
 * - 完整筛选符（如 `is:starred` / `has:note`）：已存在则移除，否则以空格拼接
 * - 前缀引导符（`#` / `@`）：直接追加到末尾便于继续输入标签名/作者名
 */
export function appendSearchToken(currentQuery: string, token: string): string {
  const trimmedToken = token.trim();
  if (!trimmedToken) return currentQuery;

  const isPrefix = trimmedToken === '#' || trimmedToken === '@';
  if (isPrefix) {
    const trimmedRight = currentQuery.trimEnd();
    if (!trimmedRight) return trimmedToken;
    if (trimmedRight.endsWith(trimmedToken)) return trimmedRight;
    return `${trimmedRight} ${trimmedToken}`;
  }

  const exactPattern = new RegExp(`(^|\\s)${escapeRegExp(trimmedToken)}(?=\\s|$)`, 'i');
  if (exactPattern.test(currentQuery)) {
    return currentQuery
      .replace(new RegExp(`(?:^|\\s)${escapeRegExp(trimmedToken)}(?=\\s|$)`, 'gi'), ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const trimmed = currentQuery.trim();
  return trimmed ? `${trimmed} ${trimmedToken}` : trimmedToken;
}

/**
 * 搜索框聚焦时展示的轻量辅助浮层/条：
 * 提供常用筛选芯片快捷插入，以及最近搜索历史的一键回填、单条删除与清空。
 */
export function SearchAssistBar({
  query = '',
  history = [],
  onInsertToken,
  onSelectHistory,
  onRemoveHistory,
  onClearHistory,
  compact = false,
  className,
}: SearchAssistBarProps) {
  const preventBlur = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
  };

  return (
    <section
      data-testid="search-assist-bar"
      aria-label="搜索快捷筛选与历史"
      className={cn(
        'rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-xs text-[var(--text-primary)] shadow-[var(--shadow-popover)]',
        compact ? 'p-2' : 'p-2.5',
        className,
      )}
    >
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px] font-medium text-[var(--text-muted)]">
          <span>快捷筛选</span>
          <span>支持 &quot;精确短语&quot; 与 -排除词</span>
        </div>

        <div data-testid="search-assist-chips" className="flex flex-wrap gap-1">
          {SEARCH_ASSIST_CHIPS.map((chip) => {
            const active = isTokenActive(query, chip);
            return (
              <button
                key={chip.id}
                type="button"
                data-testid={`search-assist-chip-${chip.id}`}
                aria-pressed={chip.isPrefix ? undefined : active}
                title={chip.description}
                onMouseDown={preventBlur}
                onClick={() => onInsertToken(chip.token)}
                className={cn(
                  'inline-flex items-center rounded-[var(--radius-chip)] px-2 py-0.5 text-[11px] font-medium transition-colors duration-120 cursor-pointer',
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] ring-1 ring-inset ring-[var(--accent)]/35'
                    : 'bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)]',
                )}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      </div>

      {history.length > 0 && (
        <div
          data-testid="search-assist-history"
          className="mt-2 border-t border-[var(--border-subtle)] pt-2"
        >
          <div className="mb-1 flex items-center justify-between gap-2 text-[10px] font-medium text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3" />
              最近搜索
            </span>
            {onClearHistory && (
              <button
                type="button"
                data-testid="search-history-clear"
                onMouseDown={preventBlur}
                onClick={onClearHistory}
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger-text)] cursor-pointer"
              >
                <Trash2 className="h-2.5 w-2.5" />
                清空
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-1">
            {history.map((term) => (
              <span
                key={term}
                className="inline-flex max-w-full items-center rounded-[var(--radius-chip)] bg-[var(--bg-control)] text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)]"
              >
                <button
                  type="button"
                  data-testid="search-history-item"
                  onMouseDown={preventBlur}
                  onClick={() => onSelectHistory?.(term)}
                  title={`填入搜索词：${term}`}
                  className="max-w-[180px] truncate px-2 py-0.5 text-left hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {term}
                </button>
                {onRemoveHistory && (
                  <button
                    type="button"
                    data-testid="search-history-remove"
                    aria-label={`删除搜索历史：${term}`}
                    onMouseDown={preventBlur}
                    onClick={() => onRemoveHistory(term)}
                    className="mr-0.5 rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--danger-text)] cursor-pointer"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
