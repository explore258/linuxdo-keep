import { z } from 'zod';

export type ContentType = 'guide' | 'tool' | 'deal' | 'api' | 'discussion' | 'resource' | 'other';

export type Timeliness = 'evergreen' | 'time-sensitive';
export type AiStatus = 'pending' | 'processing' | 'done' | 'review' | 'failed' | 'skipped';
export type ReadStatus = 'unread' | 'read' | 'archived';
export type AliveStatus = 'unknown' | 'alive' | 'deleted' | 'forbidden';
export type BookmarkSortBy =
  'createdAt' | 'importedAt' | 'postCreatedAt' | 'updatedAt' | 'confidence';
export type SortOrder = 'desc' | 'asc';

export type BookmarkFieldGroup =
  | 'note'
  | 'readStatus'
  | 'folderId'
  | 'tags'
  | 'starred'
  | 'deletedAt'
  | 'ai'
  | 'aliveStatus'
  | 'meta'
  | 'remindAt';

export type FolderFieldGroup = 'name' | 'description' | 'icon' | 'color' | 'order';

export type BookmarkFieldTimestamps = Partial<Record<BookmarkFieldGroup, number>>;
export type FolderFieldTimestamps = Partial<Record<FolderFieldGroup, number>>;
export type BookmarkFieldHashes = Partial<Record<BookmarkFieldGroup, string>>;
export type FolderFieldHashes = Partial<Record<FolderFieldGroup, string>>;

export interface TagMetaEntry {
  tag: string;
  addedAt?: number;
  removedAt?: number;
}

export type TombstoneKind = 'bookmark' | 'folder';

/** 持久化永久删除墓碑（Dexie v4 新增，防止旧备份或旧快照复活已永久删除项） */
export interface TombstoneRecord {
  id: string; // `${kind}:${targetId}`
  kind: TombstoneKind;
  targetId: string;
  deletedAt: number;
  targetFolderId?: string;
}

export type MergeConflictEntityType = 'bookmark' | 'folder';

export type MergeConflictReason =
  | 'concurrent-edit'
  | 'equal-timestamp'
  | 'ambiguous-legacy'
  | 'remote-tombstone-vs-local-live'
  | 'displaced-old-incarnation'
  | 'tombstone-ambiguous-recreate'
  | 'native-ignored-ambiguous'
  | 'remote-folder-tombstone';

export type MergeConflictResolution = 'keep' | 'restore' | 'append' | 'dismiss';

/** 结构化同步合并冲突记录（方案 A：主值保持干净，败者与待确认候选独立留存可恢复） */
export interface MergeConflictRecord {
  id: string;
  entityType: MergeConflictEntityType;
  entityId: string;
  field: string;
  reason: MergeConflictReason;
  status: 'open' | 'resolved';
  resolution?: MergeConflictResolution;
  /** 冲突所属实体的代际诞生时间 max(recreatedAt, createdAt)，防止旧代冲突凭较晚 detectedAt 绕过 purgedBefore */
  entityBornAt?: number;
  keptValue?: unknown;
  discardedValue?: unknown;
  keptUpdatedAt?: number;
  discardedUpdatedAt?: number;
  detectedAt: number;
  resolvedAt?: number;
  updatedAt: number;
}

export interface ExtractedLink {
  label: string;
  url: string;
}

export interface AiSuggestion {
  folderName: string;
  isNewFolder: boolean;
  tags: string[];
  summary: string;
  contentType: ContentType;
  timeliness: Timeliness;
  extractedLinks: ExtractedLink[];
  confidence: number;
  estimatedTokens?: number;
}

export type AiReviewBatchAction = 'approve' | 'dismiss';

export interface AiReviewBatchItemBeforeSnapshot {
  folderId: string;
  tags: string[];
  tagMeta?: Record<string, TagMetaEntry>;
  summary: string;
  contentType: ContentType;
  timeliness: Timeliness;
  extractedLinks: ExtractedLink[];
  aiStatus: AiStatus;
  aiSuggestion?: AiSuggestion;
  aiError?: string;
  aiDismissed?: boolean;
}

export interface AiReviewBatchItemAfterSnapshot {
  folderId: string;
  tags: string[];
  summary: string;
  contentType: ContentType;
  timeliness: Timeliness;
  extractedLinks: ExtractedLink[];
  aiStatus: AiStatus;
  aiDismissed?: boolean;
  fieldTimestamps: {
    folderId?: number;
    tags?: number;
    ai?: number;
  };
  updatedAt: number;
}

export interface AiReviewBatchItemSnapshot {
  bookmarkId: string;
  title: string;
  before: AiReviewBatchItemBeforeSnapshot;
  after: AiReviewBatchItemAfterSnapshot;
}

export interface UndoAiReviewBatchSummary {
  totalItems: number;
  revertedCount: number;
  partialCount: number;
  preservedCount: number;
  skippedCount: number;
  fallbackInboxCount: number;
  deletedFolderNames: string[];
  preservedFolderNames: string[];
  preservedFields: {
    folderId: number;
    tags: number;
    ai: number;
  };
}

/** 本机私有冷表：aiReviewBatches（记录最近 AI 审核批次以便精准撤销，绝不进入导出备份与云同步） */
export interface AiReviewBatchRecord {
  id: string;
  action: AiReviewBatchAction;
  createdAt: number;
  status: 'active' | 'undone';
  undoneAt?: number;
  appliedCount: number;
  createdFolderIds: string[];
  createdFolderNames: string[];
  items: AiReviewBatchItemSnapshot[];
  lastUndoSummary?: UndoAiReviewBatchSummary;
}

/** 热表：bookmarks（单条 < 1 KB，保障侧边栏与虚拟列表毫秒级读取） */
export interface BookmarkRecord {
  id: string; // `${topicId}:${postNumber}`
  topicId: number;
  postNumber: number; // 1 为主楼，>1 为特定回复楼层
  url: string;
  title: string;
  author: string;
  discourseCategory: string;
  discourseTags: string[];
  excerpt?: string; // 原站书签摘录，空字符串表示原站未提供
  legacySummary?: string; // 旧版来源无法确认的文本，保留供核对

  // 分类与 AI 整理字段
  folderId: string;
  tags: string[];
  summary: string;
  note?: string; // 用户个人批注 / 心得备注
  contentType: ContentType;
  timeliness: Timeliness;
  extractedLinks: ExtractedLink[];
  aiSuggestion?: AiSuggestion; // 待人工审核或建议新建分类时暂存
  aiError?: string;
  aiDismissed?: boolean; // 用户已忽略建议，日常批次不再重复提交

  // 生命周期与状态
  aiStatus: AiStatus;
  readStatus: ReadStatus;
  aliveStatus: AliveStatus;
  starred?: boolean;
  starredAt?: number;
  deletedAt?: number; // 非空表示位于回收站（软删除时间戳）
  remindAt?: number;
  discoursePostId?: number; // Discourse 原生 post_id，供楼层精准补抓正文快照
  source?: 'inpage' | 'native-import' | 'native-sync';
  snapshotBackfillFailed?: boolean; // 404/403 不可补抓时标记，避免重复请求
  isPrivateMessage?: boolean; // 站内私信类书签，强制套用隐私防线
  hasSnapshot: boolean;
  snapshotSizeBytes: number;
  /** 可选：该收藏已成功离线留档的去重图片张数（不参与主元数据摘要计算） */
  archivedImageCount?: number;
  /** 可选：该收藏引用的离线图片总字节数（估算展示用，不参与主元数据摘要计算） */
  archivedImageBytes?: number;
  /** 可选：每次清空全部快照时在同一事务递增，使清空前创建的旧更新候选失效 */
  snapshotEpoch?: number;
  postCreatedAt?: number; // 原帖/楼层发布时间戳（毫秒）
  importedAt?: number; // 首次 Linux.do 原生导入/同步写入本地的时间戳（毫秒），非原站收藏时间
  createdAt: number;
  updatedAt: number;
  lastCheckedAt?: number;
  // 备份合并安全元数据（可选，保持 v1 备份完全向后兼容）
  fieldTimestamps?: BookmarkFieldTimestamps;
  fieldPrevTimestamps?: BookmarkFieldTimestamps;
  fieldPrevHashes?: BookmarkFieldHashes;
  tagMeta?: Record<string, TagMetaEntry>;
  recreatedAt?: number;
  purgedBefore?: number;
  quarantinedByTombstoneAt?: number;
}

/** 冷表：snapshots（gzip 压缩后的 Markdown 正文及可选结构数据，按需读取解压） */
export interface SnapshotRecord {
  bookmarkId: string;
  format: 'md-gzip';
  compressed: Uint8Array;
  rawCharCount: number;
  capturedAt: number;
  /** 可选：生成快照时的解析器版本（旧快照缺省，直接按 Markdown 降级读取） */
  parserVersion?: number;
  /** 可选：仅当 hasComplexStructure === true 时存储的压缩结构 JSON（普通 Markdown 可无损表达时不重复存） */
  structureCompressed?: Uint8Array;
  /** 可选：结构 JSON 原始字符数 */
  structureRawChars?: number;
  /** 可选：结构格式版本 */
  structureVersion?: number;
  /** 可选：是否包含复杂语义结构 */
  hasComplexStructure?: boolean;
  /** 可选：备份导入时声明包含必要结构但附加数据损坏/超限/版本不可读，已安全降级回退 Markdown（不保存坏字节） */
  structureDegraded?: boolean;
  /** 可选：降级原因说明（供阅读入口展示） */
  structureDegradeReason?: string;
  /** 可选：本机保存版本序号（阶段 4 单楼层更新/恢复使用） */
  revision?: number;
  /** 可选：原帖实际编辑时间戳（毫秒，仅站点提供时记录） */
  editedAt?: number;
  /** 可选：若由“恢复上一版”提交产生，记录来源版本序号 */
  restoredFromRevision?: number;
}

/** 冷表：snapshotHistory（每条收藏本机最多保留 1 份可恢复上一版，永不进入备份和云同步） */
export interface SnapshotHistoryRecord {
  bookmarkId: string;
  format: 'md-gzip';
  compressed: Uint8Array;
  rawCharCount: number;
  capturedAt: number;
  parserVersion?: number;
  structureCompressed?: Uint8Array;
  structureRawChars?: number;
  structureVersion?: number;
  hasComplexStructure?: boolean;
  revision?: number;
  editedAt?: number;
  archivedAt: number;
}

/** 分类目录极简线性图标标识（精选 24 个贴合论坛高频主题的 Lucide 图标） */
export type FolderIconKey =
  | 'folder'
  | 'folder-open'
  | 'book-open'
  | 'file-text'
  | 'bookmark'
  | 'archive'
  | 'terminal'
  | 'code'
  | 'cpu'
  | 'bot'
  | 'server'
  | 'database'
  | 'globe'
  | 'wrench'
  | 'puzzle'
  | 'key'
  | 'link'
  | 'shield'
  | 'gift'
  | 'flame'
  | 'zap'
  | 'image'
  | 'wallet'
  | 'coffee';

/** 自定义分类目录 */
export interface FolderRecord {
  id: string;
  name: string;
  description?: string;
  icon?: FolderIconKey;
  color?: string;
  order: number;
  isSystem?: boolean;
  createdAt: number;
  updatedAt?: number;
  fieldTimestamps?: FolderFieldTimestamps;
  fieldPrevTimestamps?: FolderFieldTimestamps;
  fieldPrevHashes?: FolderFieldHashes;
  recreatedAt?: number;
  purgedBefore?: number;
}

/** 持久化 AI 任务队列（支持 MV3 Service Worker 休眠后断点续跑） */
export interface AiQueueRecord {
  id?: number;
  bookmarkId: string;
  mode: 'auto' | 'review';
  status: 'queued' | 'running' | 'failed';
  attempts: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

/** 本地前置规则 */
export interface LocalRule {
  id: string;
  name: string;
  enabled: boolean;
  matchCategory?: string; // 精确或包含匹配 Discourse 板块名
  matchTag?: string; // 匹配原生标签
  titlePattern?: string; // 正则字符串
  targetFolderId: string;
  addTags: string[];
  skipAi: boolean;
}

export type AiTagMode = 'open' | 'strict';

export interface LlmConfig {
  providerName: string;
  baseUrl: string; // OpenAI 兼容端点，如 https://api.openai.com/v1
  apiKey: string;
  model: string;
  timeoutMs: number;
  maxInputChars: number;
  temperature: number;
  confidenceThreshold: number; // 低于此阈值或建议新分类时进入 review 状态
  aiTagMode: AiTagMode; // open: 优先复用允许补充；strict: 严格复用已有标签库
  disableThinking?: boolean; // 对支持思考模式的模型（如 deepseek-flash）显式关闭深度思考以提速省钱
  concurrency?: number; // 批量 AI 整理并发路数（1~5，默认 3；同帖多楼层始终自动串行防拆散）
}

export interface PrivacyConfig {
  privateCategories: string[]; // 隐私/高权限板块列表
  strategy: 'skip' | 'title-only' | 'local-only';
  localBaseUrl: string; // 如 http://localhost:11434/v1
  localModel: string;
}

export interface SyncConfig {
  provider: 'none' | 'webdav' | 'gist';
  webdavUrl: string;
  webdavUsername: string;
  webdavPassword: string;
  webdavPath: string;
  gistToken: string;
  gistId: string;
  lastSyncedAt?: number;
  /** 是否启用多端后台自动云同步（默认 false） */
  autoSyncEnabled?: boolean;
  /** 后台定时自动同步周期（分钟，允许 5 / 15 / 30 / 60，默认 15） */
  autoSyncIntervalMinutes?: number;
  /** 本地数据变更后防抖自动推送延迟（秒，范围 5–120，默认 20） */
  autoSyncDebounceSeconds?: number;
  /** WebDAV 可选同步 gzip 压缩文字快照（默认 false；GitHub Gist 始终不支持） */
  syncSnapshots?: boolean;
  /** 仅 WebDAV 生效：是否开启离线留档图片内容寻址增量同步（默认 false） */
  syncMedia?: boolean;
  /** 本机稳定随机设备标识（首次生成持久化，导出脱敏时剥离） */
  syncDeviceId?: string;
  /** 仅本机跟踪：最近一次远端 ETag（导出脱敏时剥离） */
  lastRemoteEtag?: string;
  /** 仅本机跟踪：最近一次远端修订号（导出脱敏时剥离） */
  lastRemoteRevision?: string;
  /** 仅本机跟踪：最近一次已同步快照伴生包摘要（导出脱敏时剥离） */
  lastSnapshotDigest?: string;
  /** 本机最近一次成功同步的媒体清单摘要（脱敏导出时清除） */
  lastMediaManifestDigest?: string;
}

export type SyncRuntimeStatus =
  'idle' | 'syncing' | 'synced' | 'pending' | 'conflict' | 'error' | 'offline';

export interface SyncRuntimeState {
  status: SyncRuntimeStatus;
  dirtySince?: number;
  lastAttemptAt?: number;
  lastSuccessAt?: number;
  lastDirection?: 'push' | 'pull' | 'merge';
  lastSummary?: string;
  lastError?: string;
  retryCount: number;
  nextRetryAt?: number;
  openConflictCount?: number;
  snapshotsSyncedCount?: number;
}

export interface SyncConnectionTestResult {
  ok: boolean;
  latencyMs?: number;
  remoteExists?: boolean;
  remoteBookmarkCount?: number;
  remoteRevision?: string;
  message: string;
  hint?: string;
}

export interface DiscoveredGistItem {
  id: string;
  description: string;
  updatedAt: string;
  filename: string;
  sizeBytes?: number;
}

export interface NativeBookmarkSyncConfig {
  baseOrigin: string;
  username: string;
  autoSyncEnabled: boolean; // 访问 Linux.do 时低频顺风车单向增量同步
  cooldownHours: number; // 冷却间隔小时数（6 / 12 / 24，默认 24）
  fetchFullSnapshots: boolean; // 同步/导入时同时慢速补抓完整离线正文快照
  maxSnapshotsPerRun: number; // 单次安全补抓正文上限（默认 25）
  importAsRead: boolean; // 首次全量导入的历史书签默认标为已读（增量新增仍为未读）
  triggerAiOnSync: boolean; // 新增书签自动排队进 AI 审核台（仅已配模型时生效）
  lastSyncedAt?: number;
  lastSyncSummary?: string;
  ignoredBookmarkIds: string[]; // 永久删除过的源自原生书签的 ID，防止增量同步复活
}

export type TaskOutcome = 'completed' | 'partial' | 'cancelled' | 'paused' | 'failed';

export interface TaskFailureItem {
  bookmarkId: string;
  label: string;
  reason: string;
  status?: string;
}

export interface NativeImportProgress {
  running: boolean;
  mode: 'full' | 'incremental' | 'backfill';
  phase:
    | 'idle'
    | 'detecting'
    | 'categories'
    | 'preview'
    | 'listing'
    | 'snapshots'
    | 'done'
    | 'partial'
    | 'paused'
    | 'cancelled'
    | 'error';
  message: string;
  pagesFetched: number;
  discoveredCount: number;
  importedCount: number;
  skippedCount: number;
  skippedNonPostCount: number;
  snapshotDone: number;
  snapshotTotal: number;
  snapshotFailedCount: number;
  blockedFloor?: { origin: string; topicId: number; postNumber: number };
  snapshotSource?: 'page' | 'background' | 'open-floor';
  queuedAiCount: number;
  updatedAt: number;
  outcome?: TaskOutcome;
  startedAt?: number;
  finishedAt?: number;
  canResume?: boolean;
  resumeLabel?: string;
  recoveryHint?: string;
  failedItems?: TaskFailureItem[];
  retryIds?: string[];
  batchBaseOrigin?: string;
  batchUsername?: string;
  batchContinuous?: boolean;
}

export type BatchSnapshotScope = 'selected' | 'missing' | 'failed' | 'all-in-scope';

export type BatchSnapshotItemStatus =
  'pending' | 'checking' | 'updated' | 'unchanged' | 'skipped' | 'failed' | 'cancelled';

export interface BatchSnapshotItemResult {
  bookmarkId: string;
  topicId: number;
  postNumber: number;
  title: string;
  url?: string;
  status: BatchSnapshotItemStatus;
  diffKind?:
    | 'new-snapshot'
    | 'unchanged'
    | 'content-changed'
    | 'structure-repaired'
    | 'content-and-structure';
  addedLines?: number;
  removedLines?: number;
  revision?: number;
  error?: string;
  errorStatus?: string;
  updatedAt: number;
}

export type BatchSnapshotJobStatus =
  'idle' | 'running' | 'paused' | 'cancelled' | 'done' | 'partial' | 'error';

export interface BatchSnapshotJobState {
  jobId: string;
  status: BatchSnapshotJobStatus;
  scope: BatchSnapshotScope;
  scopeLabel: string;
  total: number;
  done: number;
  updatedCount: number;
  unchangedCount: number;
  failedCount: number;
  skippedCount: number;
  cancelledCount: number;
  currentBookmarkId?: string;
  cursor: number;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  message: string;
  recoveryHint?: string;
  canResume: boolean;
  items: BatchSnapshotItemResult[];
}

export type ReaderFontFamily = 'sans' | 'serif' | 'mono';
export type ReaderFontSize = 15 | 17 | 19 | 21;
export type ReaderLineHeight = 1.5 | 1.65 | 1.78 | 2;
export type ReaderParagraphGap = 6 | 12 | 15 | 19;
export type ReaderParagraphIndent = 'off' | 'long' | 'all';
export const READER_LONG_PARAGRAPH_MIN = 38;
export type ReaderWidth = 580 | 720 | 820 | 860 | 'full';
export type DayAppTheme = 'light' | 'paper' | 'sage' | 'mist';
export type NightAppTheme =
  'charcoal' | 'classic-dark' | 'warm-night' | 'forest' | 'oled' | 'nord' | 'dusk';
export type AppTheme = 'system' | DayAppTheme | NightAppTheme;
export type ResolvedAppTheme = DayAppTheme | NightAppTheme;
export type ReaderTheme = 'follow' | ResolvedAppTheme;
export type ResolvedReaderTheme = Exclude<ReaderTheme, 'follow'>;

export interface ReaderPrefs {
  fontFamily: ReaderFontFamily;
  fontSize: ReaderFontSize;
  lineHeight: ReaderLineHeight;
  paragraphGap: ReaderParagraphGap;
  paragraphIndent: ReaderParagraphIndent;
  contentWidth: ReaderWidth;
  readingTheme: ReaderTheme;
  expandAiSummary: boolean;
  autoShowOutline: boolean;
  rememberReadingPosition: boolean;
}

export type MediaAutoArchiveMode = 'off' | 'starred' | 'folders' | 'starred-and-folders';
export type MediaQualityPreset = 'compact' | 'balanced' | 'high';
export type MediaMimeType = 'image/webp' | 'image/png' | 'image/jpeg' | 'image/gif';

export interface MediaArchiveConfig {
  /** 自动留档策略（默认 'off'，仅手动留存） */
  autoMode: MediaAutoArchiveMode;
  /** 当 autoMode 包含 'folders' 时生效的目标分类 ID 列表 */
  autoFolderIds: string[];
  /** 压缩质量预设：compact(1280/0.75) | balanced(1600/0.82) | high(2048/0.90) */
  qualityPreset: MediaQualityPreset;
  /** 单帖最多自动/一键留档张数（默认 20，上限 50） */
  maxImagesPerPost: number;
  /** 本地离线图片总占用软上限（MB，默认 200）；超限时暂停自动留档并提示清理 */
  softQuotaMb: number;
}

/** 独立冷表：mediaAssets（SHA-256 内容寻址去重二进制存储） */
export interface MediaAssetRecord {
  /** 最终存储字节的 SHA-256 小写十六进制（64 位） */
  hash: string;
  mimeType: MediaMimeType;
  /**
   * 使用 Uint8Array 存储以保证 Chrome/Firefox IndexedDB 与 fake-indexeddb 稳定可克隆；
   * UI 层按需构造 Blob URL。
   */
  bytes: Uint8Array;
  sizeBytes: number;
  originalSizeBytes: number;
  width: number;
  height: number;
  /** 动图（多帧 GIF / 动画 WebP）标记，转码器不压扁为静帧 */
  animated?: boolean;
  createdAt: number;
  lastAccessedAt: number;
}

/** 关联映射表：bookmarkMedia（收藏 ↔ 规范化图片 URL ↔ 内容哈希） */
export interface BookmarkMediaRecord {
  /** 复合主键：`${bookmarkId}::${urlHash}` */
  id: string;
  bookmarkId: string;
  /** 正文里记录的原始地址（优先 lightbox 原图 origUrl） */
  originalUrl: string;
  /** 规范化后的匹配键（去除 hash、标准化协议主机小写） */
  normalizedUrl: string;
  /** 关联 mediaAssets.hash（status === 'failed' 时为空字符串） */
  assetHash: string;
  /** 图片在正文中的顺序索引（0-based） */
  order: number;
  status: 'saved' | 'failed' | 'removed';
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface AppSettings {
  llm: LlmConfig;
  privacy: PrivacyConfig;
  sync: SyncConfig;
  nativeSync: NativeBookmarkSyncConfig;
  media: MediaArchiveConfig;
  rules: LocalRule[];
  reader: ReaderPrefs;
  theme: AppTheme;
  /** 白天模式自选色板（浅色 / 暖纸），与夜间预设独立保存 */
  dayTheme: DayAppTheme;
  /** 夜间模式自选色板（新版炭灰 / 经典深色 / 暖夜），与白天预设独立保存 */
  nightTheme: NightAppTheme;
  autoClassifyOnSave: boolean;
  autoCaptureSnapshot: boolean;
  showSnapshotImages: boolean;
  autoMarkReadOnOpen: boolean;
  showSidebarNavEntry: boolean; // 在 Linux.do 左侧导航栏显示极简 DoKeep 入口
  groupByTopic: boolean; // 列表按原帖 topicId 聚合多楼层并在阅读区连读（默认开启）
  trashRetentionDays: number; // 回收站自动清理天数（0 表示永不自动清理）
  allowedDomains: string[];
  onboardingDismissed?: boolean; // 是否已跳过或完成 30 秒开箱新手引导
  onboardingCompletedAt?: number; // 新手引导完成或跳过的时间戳（毫秒）
}

export interface StorageStats {
  bookmarkCount: number;
  snapshotCount: number;
  snapshotCompressedBytes: number;
  snapshotRawChars: number;
  mediaAssetCount: number;
  mediaMappingCount: number;
  mediaTotalBytes: number;
  mediaOriginalTotalBytes: number;
  estimatedHotBytes: number;
  pendingAiCount: number;
  reviewAiCount: number;
  starredCount: number;
  trashCount: number;
}

/** AI 分类结构化输出 Zod Schema */
export const AiClassifyOutputSchema = z.object({
  folder: z.string().trim().min(1).max(32),
  isNewFolderSuggestion: z.boolean().default(false),
  tags: z.array(z.string().trim().min(1).max(24)).max(5).default([]),
  summary: z.string().trim().min(1).max(160),
  contentType: z
    .enum(['guide', 'tool', 'deal', 'api', 'discussion', 'resource', 'other'])
    .default('other'),
  timeliness: z.enum(['evergreen', 'time-sensitive']).default('evergreen'),
  extractedLinks: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(40),
        url: z.string().trim().url(),
      }),
    )
    .max(5)
    .default([]),
  confidence: z.number().min(0).max(1).default(0.8),
});

export type AiClassifyOutput = z.infer<typeof AiClassifyOutputSchema>;

export const DEFAULT_FOLDERS: Omit<FolderRecord, 'createdAt'>[] = [
  {
    id: 'inbox',
    name: '待整理',
    description: '新收藏尚未归类',
    icon: 'folder-open',
    color: '#94a3b8',
    order: 0,
    isSystem: true,
  },
  {
    id: 'guides',
    name: '教程攻略',
    description: '技术教程、配置指南、实战经验',
    icon: 'book-open',
    color: '#14b8a6',
    order: 1,
  },
  {
    id: 'tools',
    name: '开源工具',
    description: '软件、脚本、开源项目、实用网站',
    icon: 'terminal',
    color: '#6366f1',
    order: 2,
  },
  {
    id: 'ai',
    name: 'AI 与模型',
    description: '大模型、提示词、Agent、API 技巧',
    icon: 'cpu',
    color: '#a855f7',
    order: 3,
  },
  {
    id: 'deals',
    name: '羊毛福利',
    description: '限时优惠、免费额度、活动福利',
    icon: 'gift',
    color: '#f59e0b',
    order: 4,
  },
  {
    id: 'resources',
    name: '资料资源',
    description: '文档、数据集、合集、学习资料',
    icon: 'archive',
    color: '#10b981',
    order: 5,
  },
];

export const DEFAULT_READER_PREFS: ReaderPrefs = {
  fontFamily: 'sans',
  fontSize: 17,
  lineHeight: 1.65,
  paragraphGap: 15,
  paragraphIndent: 'off',
  contentWidth: 820,
  readingTheme: 'follow',
  expandAiSummary: true,
  autoShowOutline: true,
  rememberReadingPosition: true,
};

export const DEFAULT_SETTINGS: AppSettings = {
  llm: {
    providerName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    apiKey: '',
    model: 'deepseek-flash',
    timeoutMs: 45_000,
    maxInputChars: 1400,
    temperature: 0.2,
    confidenceThreshold: 0.7,
    aiTagMode: 'open',
    disableThinking: true,
    concurrency: 3,
  },
  privacy: {
    privateCategories: ['深海', '搞七捻三', '内板', '私密'],
    strategy: 'title-only',
    localBaseUrl: 'http://localhost:11434/v1',
    localModel: 'qwen2.5:7b',
  },
  sync: {
    provider: 'none',
    webdavUrl: '',
    webdavUsername: '',
    webdavPassword: '',
    webdavPath: '/dokeep/backup.json',
    gistToken: '',
    gistId: '',
    autoSyncEnabled: false,
    autoSyncIntervalMinutes: 15,
    autoSyncDebounceSeconds: 20,
    syncSnapshots: false,
    syncMedia: false,
  },
  nativeSync: {
    baseOrigin: 'https://linux.do',
    username: '',
    autoSyncEnabled: false,
    cooldownHours: 24,
    fetchFullSnapshots: true,
    maxSnapshotsPerRun: 25,
    importAsRead: true,
    triggerAiOnSync: false,
    ignoredBookmarkIds: [],
  },
  media: {
    autoMode: 'off',
    autoFolderIds: [],
    qualityPreset: 'balanced',
    maxImagesPerPost: 20,
    softQuotaMb: 200,
  },
  rules: [],
  reader: { ...DEFAULT_READER_PREFS },
  theme: 'charcoal',
  dayTheme: 'light',
  nightTheme: 'charcoal',
  autoClassifyOnSave: true,
  autoCaptureSnapshot: true,
  showSnapshotImages: true,
  autoMarkReadOnOpen: true,
  showSidebarNavEntry: true,
  groupByTopic: true,
  trashRetentionDays: 30,
  allowedDomains: ['linux.do'],
};
