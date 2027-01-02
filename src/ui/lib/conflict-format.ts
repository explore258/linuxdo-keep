import {
  getBookmarkFieldGroupValue,
  getFolderFieldGroupValue,
  stableStringify,
} from '@/core/db/merge-meta';
import { cleanTagText } from '@/core/tags/normalize';
import type {
  AliveStatus,
  BookmarkFieldGroup,
  BookmarkRecord,
  ContentType,
  FolderFieldGroup,
  FolderRecord,
  MergeConflictEntityType,
  MergeConflictReason,
  MergeConflictRecord,
  MergeConflictResolution,
  ReadStatus,
} from '@/types';

export type ConflictBadgeTone = 'amber' | 'rose' | 'indigo' | 'teal' | 'emerald' | 'neutral';

export interface ConflictReasonMeta {
  label: string;
  description: string;
  tone: ConflictBadgeTone;
}

export interface TagDiffSummary {
  currentTags: string[];
  candidateTags: string[];
  added: string[];
  removed: string[];
  unchanged: string[];
  /** true 表示候选载荷是增量/单标签原子候选（如 { added: [...] } / { candidates: [...] }），而非完整标签数组 */
  isPartialCandidate: boolean;
}

export interface FormattedConflictValue {
  kind: 'text' | 'multiline' | 'tags' | 'lifecycle' | 'summary-list' | 'color' | 'empty';
  primary: string;
  secondary?: string;
  lines?: string[];
  tags?: string[];
  tagDiff?: TagDiffSummary;
  colorHex?: string;
  hasSnapshot?: boolean;
  snapshotCharCount?: number;
  priorConflictCount?: number;
}

export interface StaleCheckResult {
  isStale: boolean;
  entityMissing: boolean;
  currentFieldTs?: number;
  currentValue?: unknown;
  reasonText?: string;
}

export interface ConflictActionSpec {
  canKeep: boolean;
  canRestore: boolean;
  canAppend: boolean;
  showExportWithSnapshots: boolean;
  keepLabel: string;
  restoreLabel: string;
  appendLabel: string;
}

export interface ConflictViewItem {
  conflict: MergeConflictRecord;
  entityType: MergeConflictEntityType;
  entityId: string;
  entityTitle: string;
  entitySubtitle?: string;
  fieldLabel: string;
  reasonMeta: ConflictReasonMeta;
  keptTimeText: string;
  discardedTimeText: string;
  detectedTimeText: string;
  resolvedTimeText?: string;
  resolutionLabel?: string;
  keptDisplay: FormattedConflictValue;
  discardedDisplay: FormattedConflictValue;
  /** 当 isStale 为 true 时，展示当前数据库中最新生效主值 */
  liveDisplay?: FormattedConflictValue;
  liveTimeText?: string;
  stale: StaleCheckResult;
  actions: ConflictActionSpec;
  searchText: string;
}

export interface ConflictEntityGroup {
  key: string;
  entityType: MergeConflictEntityType;
  entityId: string;
  entityTitle: string;
  entitySubtitle?: string;
  openCount: number;
  staleCount: number;
  latestUpdatedAt: number;
  items: ConflictViewItem[];
}

export interface ConflictFilterOptions {
  status: 'open' | 'resolved';
  entityType: 'all' | MergeConflictEntityType;
  query: string;
}

const BOOKMARK_FIELD_LABELS: Record<string, string> = {
  note: '个人批注',
  readStatus: '阅读状态',
  folderId: '所属分类',
  tags: '个人标签',
  starred: '星标状态',
  deletedAt: '回收站状态',
  remindAt: '提醒时间',
  ai: 'AI 整理信息',
  aliveStatus: '存活状态',
  meta: '帖子元信息',
  lifecycle: '生命周期',
};

const FOLDER_FIELD_LABELS: Record<string, string> = {
  name: '分类名称',
  description: '分类说明',
  icon: '分类图标',
  color: '分类颜色',
  order: '分类排序',
  lifecycle: '分类生命周期',
};

const READ_STATUS_LABELS: Record<ReadStatus, string> = {
  unread: '未读',
  read: '已读',
  archived: '已归档',
};

const ALIVE_STATUS_LABELS: Record<AliveStatus, string> = {
  alive: '正常可访问',
  deleted: '原帖已删（404）',
  forbidden: '无访问权限（403）',
  unknown: '尚未检测',
};

const CONTENT_TYPE_LABELS: Record<ContentType, string> = {
  guide: '教程攻略',
  tool: '工具脚本',
  deal: '优惠福利',
  api: 'API / 接口',
  discussion: '讨论交流',
  resource: '资料资源',
  other: '其他',
};

const AI_STATUS_LABELS: Record<string, string> = {
  pending: '等待整理',
  processing: '整理中',
  done: '已完成',
  review: '待人工审核',
  failed: '整理失败',
  skipped: '已跳过',
};

const ICON_LABELS: Record<string, string> = {
  folder: '默认文件夹',
  'folder-open': '打开文件夹',
  'book-open': '书本教程',
  'file-text': '文档笔记',
  bookmark: '书签收藏',
  archive: '归档盒',
  terminal: '终端命令',
  code: '代码开发',
  cpu: '芯片算力',
  bot: 'AI 助手',
  server: '服务器',
  database: '数据库',
  globe: '网络站点',
  wrench: '工具维修',
  puzzle: '插件扩展',
  key: '密钥凭据',
  link: '链接资源',
  shield: '安全隐私',
  gift: '福利礼遇',
  flame: '热门精选',
  zap: '效率技巧',
  image: '图片素材',
  wallet: '财务卡券',
  coffee: '日常随笔',
};

const REASON_META_MAP: Record<MergeConflictReason, ConflictReasonMeta> = {
  'concurrent-edit': {
    label: '并发编辑',
    description: '多端各自修改了同一字段，已保留较新版本，旧版暂存供核对',
    tone: 'amber',
  },
  'equal-timestamp': {
    label: '同时刻分叉',
    description: '两侧修改时间戳相同但内容不同，已按确定性规则保留一侧',
    tone: 'indigo',
  },
  'ambiguous-legacy': {
    label: '旧版兼容待核对',
    description: '来源备份缺少字段时钟，系统已保守保留当前值并暂存另一侧候选',
    tone: 'neutral',
  },
  'remote-tombstone-vs-local-live': {
    label: '远端删除隔离',
    description: '远端已永久删除该收藏，本机活项已安全隔离至回收站（豁免自动清理）',
    tone: 'rose',
  },
  'displaced-old-incarnation': {
    label: '旧代档案保留',
    description: '远端删后重建已替换本机旧代，旧代批注、标签与快照已封装留存',
    tone: 'indigo',
  },
  'tombstone-ambiguous-recreate': {
    label: '删除后重建存疑',
    description: '远端试图重新激活已永久删除项，但缺少明确重建边界，已阻止静默复活',
    tone: 'amber',
  },
  'native-ignored-ambiguous': {
    label: '原站忽略项存疑',
    description: '该收藏位于原站忽略名单中，已阻止外部备份静默重新激活',
    tone: 'neutral',
  },
  'remote-folder-tombstone': {
    label: '远端删除分类',
    description: '远端已删除该分类，关联收藏已安全迁移至目标分类',
    tone: 'rose',
  },
};

const RESOLUTION_LABELS: Record<MergeConflictResolution, string> = {
  keep: '已保留当前值',
  restore: '已恢复候选版本',
  append: '已合并追加',
  dismiss: '已确认忽略',
};

const BOOKMARK_SCALAR_FIELDS: readonly BookmarkFieldGroup[] = [
  'note',
  'readStatus',
  'folderId',
  'starred',
  'deletedAt',
  'remindAt',
  'ai',
  'aliveStatus',
  'meta',
];

const FOLDER_SCALAR_FIELDS: readonly FolderFieldGroup[] = [
  'name',
  'description',
  'icon',
  'color',
  'order',
];

const MAX_VALID_TS = 8_640_000_000_000_000;

export function formatConflictTime(ts?: number): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0 || ts > MAX_VALID_TS) {
    return '时间未知';
  }
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '时间未知';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function formatConflictFieldLabel(
  entityType: MergeConflictEntityType,
  field: string,
): string {
  if (entityType === 'folder') {
    return FOLDER_FIELD_LABELS[field] ?? field;
  }
  return BOOKMARK_FIELD_LABELS[field] ?? field;
}

export function formatConflictReason(reason: MergeConflictReason): ConflictReasonMeta {
  return (
    REASON_META_MAP[reason] ?? {
      label: '合并冲突',
      description: '合并时发现字段分叉，请核对后选择保留或恢复',
      tone: 'neutral',
    }
  );
}

export function formatConflictResolution(resolution?: MergeConflictResolution): string | undefined {
  if (!resolution) return undefined;
  return RESOLUTION_LABELS[resolution] ?? resolution;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function extractTagList(value: unknown): { tags: string[]; isPartial: boolean } {
  if (Array.isArray(value)) {
    const tags = value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => cleanTagText(item))
      .filter(Boolean);
    return { tags: Array.from(new Set(tags)), isPartial: false };
  }
  const obj = asRecord(value);
  if (!obj) return { tags: [], isPartial: false };
  const raw = obj.added ?? obj.candidates ?? obj.tags ?? obj.removed;
  if (Array.isArray(raw)) {
    const tags = raw
      .filter((item): item is string => typeof item === 'string')
      .map((item) => cleanTagText(item))
      .filter(Boolean);
    return { tags: Array.from(new Set(tags)), isPartial: true };
  }
  if (typeof obj.tag === 'string' && cleanTagText(obj.tag)) {
    return { tags: [cleanTagText(obj.tag)], isPartial: true };
  }
  return { tags: [], isPartial: true };
}

export function computeTagDiff(
  currentTags: readonly string[],
  candidateValue: unknown,
): TagDiffSummary {
  const normalizedCurrent = Array.from(
    new Set(currentTags.map((tag) => cleanTagText(tag)).filter(Boolean)),
  );
  const currentLower = new Map(normalizedCurrent.map((t) => [t.toLowerCase(), t]));
  const extracted = extractTagList(candidateValue);
  const candidateLower = new Map(extracted.tags.map((t) => [t.toLowerCase(), t]));

  const added: string[] = [];
  const unchanged: string[] = [];
  const removed: string[] = [];

  for (const [key, tag] of candidateLower.entries()) {
    if (currentLower.has(key)) {
      unchanged.push(tag);
    } else {
      added.push(tag);
    }
  }

  if (!extracted.isPartial) {
    for (const [key, tag] of currentLower.entries()) {
      if (!candidateLower.has(key)) {
        removed.push(tag);
      }
    }
  }

  return {
    currentTags: normalizedCurrent,
    candidateTags: extracted.tags,
    added,
    removed,
    unchanged,
    isPartialCandidate: extracted.isPartial,
  };
}

function resolveFolderName(folderId: unknown, folderMap: Map<string, FolderRecord>): string {
  if (typeof folderId !== 'string' || !folderId.trim()) return '未知分类';
  const found = folderMap.get(folderId);
  return found ? found.name : '未知分类';
}

export function formatConflictValue(params: {
  entityType: MergeConflictEntityType;
  field: string;
  reason: MergeConflictReason;
  side: 'kept' | 'discarded' | 'live';
  value: unknown;
  folderMap: Map<string, FolderRecord>;
  currentTagsForDiff?: readonly string[];
}): FormattedConflictValue {
  const { entityType, field, reason, side, value, folderMap, currentTagsForDiff } = params;

  if (entityType === 'folder') {
    if (field === 'lifecycle') {
      const obj = asRecord(value);
      if (side === 'kept') {
        const deletedAt =
          typeof obj?.deletedAt === 'number' ? formatConflictTime(obj.deletedAt) : '时间未知';
        const targetName = resolveFolderName(obj?.targetFolderId, folderMap);
        return {
          kind: 'lifecycle',
          primary: '远端已删除该分类',
          lines: [`删除时间：${deletedAt}`, `原分类收藏已迁移至「${targetName}」`],
        };
      }
      const lines: string[] = [];
      if (typeof obj?.name === 'string' && obj.name.trim())
        lines.push(`原分类名：${obj.name.trim()}`);
      if (typeof obj?.description === 'string' && obj.description.trim()) {
        lines.push(`原说明：${obj.description.trim()}`);
      }
      if (typeof obj?.icon === 'string' && obj.icon.trim()) {
        lines.push(`原图标：${ICON_LABELS[obj.icon] ?? obj.icon}`);
      }
      return {
        kind: 'lifecycle',
        primary: '本机原分类信息',
        lines: lines.length > 0 ? lines : ['无额外分类详情'],
      };
    }

    if (field === 'name') {
      const text = typeof value === 'string' ? value.trim() : '';
      return text ? { kind: 'text', primary: text } : { kind: 'empty', primary: '（未命名）' };
    }

    if (field === 'description') {
      const text = typeof value === 'string' ? value.trim() : '';
      return text
        ? { kind: 'multiline', primary: text }
        : { kind: 'empty', primary: '（无分类说明）' };
    }

    if (field === 'icon') {
      const key = typeof value === 'string' ? value.trim() : '';
      return key
        ? { kind: 'text', primary: ICON_LABELS[key] ?? '自定义图标' }
        : { kind: 'empty', primary: '（默认图标）' };
    }

    if (field === 'color') {
      const hex = typeof value === 'string' ? value.trim() : '';
      return hex
        ? { kind: 'color', primary: hex, colorHex: hex }
        : { kind: 'empty', primary: '（默认配色）' };
    }

    if (field === 'order') {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return { kind: 'text', primary: `第 ${value + 1} 位` };
      }
      return { kind: 'empty', primary: '（默认排序）' };
    }
  }

  // Bookmark 字段
  if (field === 'folderId') {
    return {
      kind: 'text',
      primary: resolveFolderName(value, folderMap),
    };
  }

  if (field === 'readStatus') {
    const label =
      typeof value === 'string' && value in READ_STATUS_LABELS
        ? READ_STATUS_LABELS[value as ReadStatus]
        : '未知状态';
    return { kind: 'text', primary: label };
  }

  if (field === 'starred') {
    return {
      kind: 'text',
      primary: value ? '已加星标' : '未加星标',
    };
  }

  if (field === 'deletedAt') {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return {
        kind: 'text',
        primary: `回收站（${formatConflictTime(value)}）`,
      };
    }
    return { kind: 'text', primary: '活跃收藏' };
  }

  if (field === 'remindAt') {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return { kind: 'text', primary: formatConflictTime(value) };
    }
    return { kind: 'empty', primary: '（未设置提醒）' };
  }

  if (field === 'note') {
    const text = typeof value === 'string' ? value.trim() : '';
    return text
      ? { kind: 'multiline', primary: text }
      : { kind: 'empty', primary: '（无个人批注）' };
  }

  if (field === 'tags') {
    if (side === 'discarded') {
      const diff = computeTagDiff(currentTagsForDiff ?? [], value);
      if (diff.candidateTags.length === 0) {
        return {
          kind: 'tags',
          primary: '（空标签集）',
          tags: [],
          tagDiff: diff,
        };
      }
      return {
        kind: 'tags',
        primary: diff.isPartialCandidate
          ? `待确认标签（${diff.candidateTags.length} 个）`
          : `候选标签（${diff.candidateTags.length} 个）`,
        tags: diff.candidateTags,
        tagDiff: diff,
      };
    }

    const obj = asRecord(value);
    if (obj && (obj.removed || obj.active === false)) {
      const removedTags = extractTagList(value).tags;
      return {
        kind: 'tags',
        primary: removedTags.length > 0 ? '当前未包含以下标签' : '当前无标签',
        secondary:
          removedTags.length > 0
            ? `已移除：${removedTags.map((t) => `#${t}`).join('、')}`
            : undefined,
        tags: currentTagsForDiff ? [...currentTagsForDiff] : [],
      };
    }

    const extracted = extractTagList(value);
    return {
      kind: 'tags',
      primary: extracted.tags.length > 0 ? `共 ${extracted.tags.length} 个标签` : '（暂无标签）',
      tags: extracted.tags,
    };
  }

  if (field === 'ai') {
    const obj = asRecord(value);
    if (!obj) return { kind: 'empty', primary: '（无 AI 整理信息）' };
    const lines: string[] = [];
    if (typeof obj.summary === 'string' && obj.summary.trim()) {
      lines.push(`摘要：${obj.summary.trim()}`);
    }
    if (typeof obj.contentType === 'string' && obj.contentType in CONTENT_TYPE_LABELS) {
      lines.push(`内容类型：${CONTENT_TYPE_LABELS[obj.contentType as ContentType]}`);
    }
    if (typeof obj.aiStatus === 'string') {
      lines.push(`状态：${AI_STATUS_LABELS[obj.aiStatus] ?? obj.aiStatus}`);
    }
    const suggestion = asRecord(obj.aiSuggestion);
    if (suggestion && typeof suggestion.folderName === 'string') {
      lines.push(`建议分类：${suggestion.folderName}`);
    }
    return {
      kind: 'summary-list',
      primary: lines[0] ?? 'AI 整理元数据',
      lines,
    };
  }

  if (field === 'aliveStatus') {
    const obj = asRecord(value);
    if (!obj) return { kind: 'empty', primary: '（未知存活状态）' };
    const status =
      typeof obj.aliveStatus === 'string' && obj.aliveStatus in ALIVE_STATUS_LABELS
        ? ALIVE_STATUS_LABELS[obj.aliveStatus as AliveStatus]
        : '未知状态';
    const lines: string[] = [`状态：${status}`];
    if (typeof obj.lastCheckedAt === 'number' && obj.lastCheckedAt > 0) {
      lines.push(`最近巡检：${formatConflictTime(obj.lastCheckedAt)}`);
    }
    if (obj.snapshotBackfillFailed === true) {
      lines.push('正文补抓：曾失败');
    }
    return {
      kind: 'summary-list',
      primary: status,
      lines,
    };
  }

  if (field === 'meta') {
    const obj = asRecord(value);
    if (!obj) return { kind: 'empty', primary: '（无帖子元信息）' };
    const lines: string[] = [];
    if (typeof obj.title === 'string' && obj.title.trim()) {
      lines.push(`标题：${obj.title.trim()}`);
    }
    if (typeof obj.author === 'string' && obj.author.trim()) {
      lines.push(`作者：@${obj.author.trim()}`);
    }
    if (typeof obj.discourseCategory === 'string' && obj.discourseCategory.trim()) {
      lines.push(`原板块：${obj.discourseCategory.trim()}`);
    }
    if (typeof obj.excerpt === 'string' && obj.excerpt.trim()) {
      const brief = obj.excerpt.trim().slice(0, 90);
      lines.push(`摘录：${brief}${obj.excerpt.trim().length > 90 ? '…' : ''}`);
    }
    return {
      kind: 'summary-list',
      primary: lines[0] ?? '帖子元信息',
      lines,
    };
  }

  if (field === 'lifecycle') {
    const obj = asRecord(value);
    if (reason === 'remote-tombstone-vs-local-live') {
      if (side === 'kept') {
        const delTime =
          typeof obj?.deletedAt === 'number' ? formatConflictTime(obj.deletedAt) : '时间未知';
        return {
          kind: 'lifecycle',
          primary: '远端已永久删除（当前已隔离至回收站）',
          lines: [
            `远端删除时间：${delTime}`,
            '安全策略：已隔离并豁免回收站自动清理，离线快照与批注均完好保留',
          ],
        };
      }
      const lines: string[] = [];
      if (typeof obj?.title === 'string' && obj.title.trim()) {
        lines.push(`标题：${obj.title.trim()}`);
      }
      if (typeof obj?.note === 'string' && obj.note.trim()) {
        lines.push(`个人批注：${obj.note.trim()}`);
      }
      if (typeof obj?.updatedAt === 'number' && obj.updatedAt > 0) {
        lines.push(`本机最后编辑：${formatConflictTime(obj.updatedAt)}`);
      }
      return {
        kind: 'lifecycle',
        primary: '本机活跃收藏状态',
        lines: lines.length > 0 ? lines : ['本机仍保留活跃收藏与快照'],
      };
    }

    if (reason === 'displaced-old-incarnation') {
      if (side === 'kept') {
        const recreatedAt =
          typeof obj?.recreatedAt === 'number' ? formatConflictTime(obj.recreatedAt) : '时间未知';
        return {
          kind: 'lifecycle',
          primary: '远端删后重建的新版本（当前生效）',
          lines: [`重建时间：${recreatedAt}`, '新版本已取代旧代成为本机当前收藏'],
        };
      }
      const lines: string[] = [];
      if (typeof obj?.title === 'string' && obj.title.trim()) {
        lines.push(`旧代标题：${obj.title.trim()}`);
      }
      if (typeof obj?.folderId === 'string') {
        lines.push(`旧代分类：${resolveFolderName(obj.folderId, folderMap)}`);
      }
      const oldTags = Array.isArray(obj?.tags)
        ? obj.tags.filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
        : [];
      if (oldTags.length > 0) {
        lines.push(`旧代标签：${oldTags.map((t) => `#${t}`).join(' ')}`);
      }
      if (typeof obj?.note === 'string' && obj.note.trim()) {
        lines.push(`旧代批注：${obj.note.trim()}`);
      }
      const hasSnap = Boolean(
        (typeof obj?.snapshotMarkdown === 'string' && obj.snapshotMarkdown.length > 0) ||
          (typeof obj?.snapshotGzipBase64 === 'string' && obj.snapshotGzipBase64.length > 0),
      );
      const snapChars =
        typeof obj?.snapshotRawCharCount === 'number'
          ? obj.snapshotRawCharCount
          : typeof obj?.snapshotMarkdown === 'string'
            ? obj.snapshotMarkdown.length
            : undefined;
      if (hasSnap) {
        lines.push(
          snapChars
            ? `旧代离线快照：已封存（约 ${snapChars.toLocaleString()} 字）`
            : '旧代离线快照：已封存',
        );
      } else {
        lines.push('旧代离线快照：无');
      }
      const priorCount = Array.isArray(obj?.priorConflicts) ? obj.priorConflicts.length : 0;
      if (priorCount > 0) {
        lines.push(`旧代历史未决冲突：附带封存 ${priorCount} 条`);
      }
      return {
        kind: 'lifecycle',
        primary: '被替换的本机旧代可恢复档案',
        lines,
        hasSnapshot: hasSnap,
        snapshotCharCount: snapChars,
        priorConflictCount: priorCount,
      };
    }

    if (reason === 'tombstone-ambiguous-recreate') {
      if (side === 'kept') {
        const delTime =
          typeof obj?.deletedAt === 'number' ? formatConflictTime(obj.deletedAt) : '时间未知';
        return {
          kind: 'lifecycle',
          primary: '本机已永久删除（墓碑生效）',
          lines: [`删除时间：${delTime}`],
        };
      }
      const lines: string[] = [];
      if (typeof obj?.title === 'string' && obj.title.trim())
        lines.push(`远端标题：${obj.title.trim()}`);
      if (typeof obj?.note === 'string' && obj.note.trim())
        lines.push(`远端批注：${obj.note.trim()}`);
      return {
        kind: 'lifecycle',
        primary: '远端尝试重新激活的记录',
        lines: lines.length > 0 ? lines : ['缺少明确重建边界，已拦截'],
      };
    }

    if (reason === 'native-ignored-ambiguous') {
      if (side === 'kept') {
        return {
          kind: 'lifecycle',
          primary: '本机已加入原站忽略名单',
          lines: ['已阻止外部备份重新导入此条目'],
        };
      }
      const lines: string[] = [];
      if (typeof obj?.title === 'string' && obj.title.trim())
        lines.push(`备份标题：${obj.title.trim()}`);
      if (typeof obj?.note === 'string' && obj.note.trim())
        lines.push(`备份批注：${obj.note.trim()}`);
      return {
        kind: 'lifecycle',
        primary: '外部备份中的原站记录',
        lines: lines.length > 0 ? lines : ['不含明确重建标记，已拦截'],
      };
    }
  }

  if (value === undefined || value === null || value === '') {
    return { kind: 'empty', primary: '（空）' };
  }
  if (typeof value === 'boolean') {
    return { kind: 'text', primary: value ? '是' : '否' };
  }
  if (typeof value === 'number') {
    return { kind: 'text', primary: String(value) };
  }
  if (typeof value === 'string') {
    return value.includes('\n')
      ? { kind: 'multiline', primary: value }
      : { kind: 'text', primary: value };
  }
  return { kind: 'text', primary: '结构化记录（请参考摘要）' };
}

/** 检测冲突记录与本机数据库当前实时状态是否存在版本偏移（与 repository.ts 校验逻辑严格对齐） */
export function detectConflictStale(
  conflict: MergeConflictRecord,
  bookmarkMap: Map<string, BookmarkRecord>,
  folderMap: Map<string, FolderRecord>,
): StaleCheckResult {
  if (conflict.status === 'resolved') {
    return { isStale: false, entityMissing: false };
  }

  if (conflict.entityType === 'bookmark') {
    const existing = bookmarkMap.get(conflict.entityId);
    if (!existing) {
      if (conflict.field === 'lifecycle') {
        return { isStale: false, entityMissing: false };
      }
      return {
        isStale: true,
        entityMissing: true,
        reasonText: '对应收藏已在本机被永久删除',
      };
    }

    if (BOOKMARK_SCALAR_FIELDS.includes(conflict.field as BookmarkFieldGroup)) {
      const field = conflict.field as BookmarkFieldGroup;
      const explicitFieldTs = existing.fieldTimestamps?.[field];
      const currentFieldTs = explicitFieldTs ?? existing.updatedAt;
      const currentValue = getBookmarkFieldGroupValue(existing, field);
      const tsChanged =
        explicitFieldTs !== undefined
          ? conflict.keptUpdatedAt !== undefined && explicitFieldTs !== conflict.keptUpdatedAt
          : existing.updatedAt > Math.max(conflict.keptUpdatedAt ?? 0, conflict.detectedAt);
      const valChanged = stableStringify(currentValue) !== stableStringify(conflict.keptValue);
      if (tsChanged || valChanged) {
        return {
          isStale: true,
          entityMissing: false,
          currentFieldTs,
          currentValue,
          reasonText: '本机主值已更新（自检测后有新编辑）',
        };
      }
      return { isStale: false, entityMissing: false, currentFieldTs, currentValue };
    }

    if (conflict.field === 'tags') {
      const explicitFieldTs = existing.fieldTimestamps?.tags;
      const currentFieldTs = explicitFieldTs ?? existing.updatedAt;
      const currentValue = existing.tags;
      const tsChanged =
        explicitFieldTs !== undefined
          ? conflict.keptUpdatedAt !== undefined && explicitFieldTs > conflict.keptUpdatedAt
          : existing.updatedAt > Math.max(conflict.keptUpdatedAt ?? 0, conflict.detectedAt);
      if (tsChanged) {
        return {
          isStale: true,
          entityMissing: false,
          currentFieldTs,
          currentValue,
          reasonText: '本机标签已更新（自检测后有新编辑）',
        };
      }
      return { isStale: false, entityMissing: false, currentFieldTs, currentValue };
    }

    return { isStale: false, entityMissing: false };
  }

  // Folder
  const existing = folderMap.get(conflict.entityId);
  if (!existing) {
    if (conflict.field === 'lifecycle') {
      return { isStale: false, entityMissing: false };
    }
    return {
      isStale: true,
      entityMissing: true,
      reasonText: '对应分类已在本机被删除',
    };
  }

  if (FOLDER_SCALAR_FIELDS.includes(conflict.field as FolderFieldGroup)) {
    const field = conflict.field as FolderFieldGroup;
    const explicitFieldTs = existing.fieldTimestamps?.[field];
    const fallbackTs = existing.updatedAt ?? existing.createdAt ?? 0;
    const currentFieldTs = explicitFieldTs ?? fallbackTs;
    const currentValue = getFolderFieldGroupValue(existing, field);
    const tsChanged =
      explicitFieldTs !== undefined
        ? conflict.keptUpdatedAt !== undefined && explicitFieldTs !== conflict.keptUpdatedAt
        : fallbackTs > Math.max(conflict.keptUpdatedAt ?? 0, conflict.detectedAt);
    const valChanged = stableStringify(currentValue) !== stableStringify(conflict.keptValue);
    if (tsChanged || valChanged) {
      return {
        isStale: true,
        entityMissing: false,
        currentFieldTs,
        currentValue,
        reasonText: '本机分类属性已更新（自检测后有新编辑）',
      };
    }
    return { isStale: false, entityMissing: false, currentFieldTs, currentValue };
  }

  return { isStale: false, entityMissing: false };
}

export function getConflictActions(
  conflict: MergeConflictRecord,
  bookmarkMap: Map<string, BookmarkRecord>,
  folderMap: Map<string, FolderRecord>,
  stale: StaleCheckResult,
): ConflictActionSpec {
  const defaultSpec: ConflictActionSpec = {
    canKeep: !stale.entityMissing,
    canRestore: false,
    canAppend: false,
    showExportWithSnapshots: false,
    keepLabel: stale.isStale ? '保留最新主值并结束冲突' : '保留当前',
    restoreLabel: stale.isStale ? '仍以候选覆盖' : '恢复此版本',
    appendLabel: stale.isStale ? '仍以候选追加' : '合并追加',
  };

  if (conflict.status === 'resolved' || stale.entityMissing) {
    return { ...defaultSpec, canKeep: false, canRestore: false, canAppend: false };
  }

  if (conflict.entityType === 'bookmark') {
    const bookmark = bookmarkMap.get(conflict.entityId);
    switch (conflict.field) {
      case 'note':
        return {
          ...defaultSpec,
          canRestore: true,
          canAppend: true,
        };
      case 'tags': {
        const isFullArray = Array.isArray(conflict.discardedValue);
        return {
          ...defaultSpec,
          canRestore: isFullArray,
          canAppend: true,
          restoreLabel: stale.isStale ? '仍以候选标签替换' : '恢复候选标签',
          appendLabel: stale.isStale ? '仍合并追加标签' : '合并追加标签',
        };
      }
      case 'readStatus':
      case 'folderId':
      case 'starred':
      case 'deletedAt':
        return {
          ...defaultSpec,
          canRestore: true,
        };
      case 'lifecycle': {
        if (conflict.reason === 'remote-tombstone-vs-local-live') {
          const isQuarantined = Boolean(bookmark?.quarantinedByTombstoneAt);
          return {
            ...defaultSpec,
            canKeep: true,
            canRestore: isQuarantined,
            keepLabel: isQuarantined ? '保留删除隔离' : '确认已核对（标记已解决）',
            restoreLabel: '恢复为活跃收藏（解除隔离）',
          };
        }
        if (conflict.reason === 'displaced-old-incarnation') {
          return {
            ...defaultSpec,
            canKeep: true,
            canRestore: false,
            canAppend: false,
            showExportWithSnapshots: true,
            keepLabel: '确认已核对（标记已解决）',
          };
        }
        return {
          ...defaultSpec,
          canKeep: true,
          keepLabel: '确认已核对（标记已解决）',
        };
      }
      default:
        // ai / meta / aliveStatus / remindAt
        return {
          ...defaultSpec,
          canKeep: true,
          keepLabel: stale.isStale ? '保留最新主值并结束冲突' : '保留当前（确认已核对）',
        };
    }
  }

  // Folder
  const folder = folderMap.get(conflict.entityId);
  if (conflict.field === 'lifecycle') {
    return {
      ...defaultSpec,
      canKeep: true,
      keepLabel: '确认已核对（标记已解决）',
    };
  }
  if (conflict.field === 'description') {
    return {
      ...defaultSpec,
      canRestore: true,
      canAppend: true,
    };
  }
  if (conflict.field === 'name' || conflict.field === 'order') {
    return {
      ...defaultSpec,
      canRestore: !folder?.isSystem,
    };
  }
  if (conflict.field === 'icon' || conflict.field === 'color') {
    return {
      ...defaultSpec,
      canRestore: true,
    };
  }
  return defaultSpec;
}

function resolveEntityMeta(
  conflict: MergeConflictRecord,
  bookmarkMap: Map<string, BookmarkRecord>,
  folderMap: Map<string, FolderRecord>,
): { title: string; subtitle?: string } {
  if (conflict.entityType === 'bookmark') {
    const bookmark = bookmarkMap.get(conflict.entityId);
    if (bookmark) {
      const floorLabel = bookmark.postNumber > 1 ? `第 ${bookmark.postNumber} 楼` : '主楼';
      const authorPart = bookmark.author ? `@${bookmark.author}` : '';
      return {
        title: bookmark.title || `帖子 #${bookmark.topicId}`,
        subtitle: [floorLabel, authorPart, bookmark.discourseCategory].filter(Boolean).join(' · '),
      };
    }
    const discardedObj = asRecord(conflict.discardedValue);
    const fallbackTitle =
      typeof discardedObj?.title === 'string' && discardedObj.title.trim()
        ? discardedObj.title.trim()
        : `收藏 ${conflict.entityId}`;
    return {
      title: fallbackTitle,
      subtitle: '已不在活跃列表',
    };
  }

  const folder = folderMap.get(conflict.entityId);
  if (folder) {
    return {
      title: folder.name,
      subtitle: folder.isSystem ? '系统内置分类' : '自定义分类',
    };
  }
  const discardedObj = asRecord(conflict.discardedValue);
  const fallbackName =
    typeof discardedObj?.name === 'string' && discardedObj.name.trim()
      ? discardedObj.name.trim()
      : `分类 ${conflict.entityId}`;
  return {
    title: fallbackName,
    subtitle: '已删除分类',
  };
}

export function buildConflictViewItems(
  conflicts: readonly MergeConflictRecord[],
  bookmarks: readonly BookmarkRecord[],
  folders: readonly FolderRecord[],
): ConflictViewItem[] {
  const bookmarkMap = new Map(bookmarks.map((b) => [b.id, b]));
  const folderMap = new Map(folders.map((f) => [f.id, f]));

  return conflicts.map((conflict) => {
    const meta = resolveEntityMeta(conflict, bookmarkMap, folderMap);
    const fieldLabel = formatConflictFieldLabel(conflict.entityType, conflict.field);
    const reasonMeta = formatConflictReason(conflict.reason);
    const stale = detectConflictStale(conflict, bookmarkMap, folderMap);
    const actions = getConflictActions(conflict, bookmarkMap, folderMap, stale);

    const bookmark =
      conflict.entityType === 'bookmark' ? bookmarkMap.get(conflict.entityId) : undefined;
    const currentTagsForDiff =
      conflict.field === 'tags'
        ? bookmark
          ? bookmark.tags
          : extractTagList(conflict.keptValue).tags
        : undefined;

    const keptDisplay = formatConflictValue({
      entityType: conflict.entityType,
      field: conflict.field,
      reason: conflict.reason,
      side: 'kept',
      value: conflict.keptValue,
      folderMap,
      currentTagsForDiff,
    });

    const discardedDisplay = formatConflictValue({
      entityType: conflict.entityType,
      field: conflict.field,
      reason: conflict.reason,
      side: 'discarded',
      value: conflict.discardedValue,
      folderMap,
      currentTagsForDiff,
    });

    const liveDisplay =
      stale.isStale && !stale.entityMissing
        ? formatConflictValue({
            entityType: conflict.entityType,
            field: conflict.field,
            reason: conflict.reason,
            side: 'live',
            value: stale.currentValue,
            folderMap,
            currentTagsForDiff,
          })
        : undefined;

    const searchParts = [
      meta.title,
      meta.subtitle ?? '',
      fieldLabel,
      reasonMeta.label,
      keptDisplay.primary,
      ...(keptDisplay.lines ?? []),
      ...(keptDisplay.tags ?? []),
      discardedDisplay.primary,
      ...(discardedDisplay.lines ?? []),
      ...(discardedDisplay.tags ?? []),
      liveDisplay?.primary ?? '',
    ];

    return {
      conflict,
      entityType: conflict.entityType,
      entityId: conflict.entityId,
      entityTitle: meta.title,
      entitySubtitle: meta.subtitle,
      fieldLabel,
      reasonMeta,
      keptTimeText: formatConflictTime(conflict.keptUpdatedAt),
      discardedTimeText: formatConflictTime(conflict.discardedUpdatedAt),
      detectedTimeText: formatConflictTime(conflict.detectedAt),
      resolvedTimeText: conflict.resolvedAt ? formatConflictTime(conflict.resolvedAt) : undefined,
      resolutionLabel: formatConflictResolution(conflict.resolution),
      keptDisplay,
      discardedDisplay,
      liveDisplay,
      liveTimeText: stale.currentFieldTs ? formatConflictTime(stale.currentFieldTs) : undefined,
      stale,
      actions,
      searchText: searchParts.join(' ').toLowerCase(),
    };
  });
}

export function filterConflictItems(
  items: readonly ConflictViewItem[],
  filter: ConflictFilterOptions,
): ConflictViewItem[] {
  const q = filter.query.trim().toLowerCase();
  return items.filter((item) => {
    if (item.conflict.status !== filter.status) return false;
    if (filter.entityType !== 'all' && item.entityType !== filter.entityType) return false;
    if (q && !item.searchText.includes(q)) return false;
    return true;
  });
}

export function groupConflictsByEntity(items: readonly ConflictViewItem[]): ConflictEntityGroup[] {
  const map = new Map<string, ConflictEntityGroup>();
  for (const item of items) {
    const key = `${item.entityType}:${item.entityId}`;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        entityType: item.entityType,
        entityId: item.entityId,
        entityTitle: item.entityTitle,
        entitySubtitle: item.entitySubtitle,
        openCount: 0,
        staleCount: 0,
        latestUpdatedAt: item.conflict.updatedAt,
        items: [],
      };
      map.set(key, group);
    }
    group.items.push(item);
    if (item.conflict.status === 'open') group.openCount += 1;
    if (item.stale.isStale) group.staleCount += 1;
    if (item.conflict.updatedAt > group.latestUpdatedAt) {
      group.latestUpdatedAt = item.conflict.updatedAt;
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => b.latestUpdatedAt - a.latestUpdatedAt || a.key.localeCompare(b.key),
  );
}
