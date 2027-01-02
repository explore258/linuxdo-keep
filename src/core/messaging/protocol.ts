import { defineExtensionMessaging } from '@webext-core/messaging';
import type { ApplySnapshotUpdateResult, SnapshotUpdateCandidate } from '@/core/db/snapshot-update';
import type { NativeCleanupForumResult } from '@/core/discourse/native-cleanup';
import type { NativeCleanupTarget } from '@/core/sync/native-cleanup-state';
import type {
  AliveStatus,
  BatchSnapshotJobState,
  BatchSnapshotScope,
  DiscoveredGistItem,
  NativeImportProgress,
  SyncConfig,
  SyncConnectionTestResult,
  SyncRuntimeState,
} from '@/types';

export interface SaveBookmarkPayload {
  topicId: number;
  postNumber: number;
  url: string;
  title: string;
  author: string;
  discourseCategory: string;
  discourseTags: string[];
  postCreatedAt?: number;
  rawHtml: string;
  isPrivateMessage?: boolean;
  triggerAi?: boolean;
}

export interface SaveBookmarkResponse {
  bookmarkId: string;
  duplicated: boolean;
  snapshotBytes: number;
  snapshotDisabled?: boolean;
  snapshotSkippedReason?: string;
  snapshotSkippedDetail?: string;
}

export interface ImportNativeResponse {
  imported: number;
  skipped: number;
  skippedNonPost: number;
  snapshotsFetched: number;
  snapshotsUnavailable: number;
  remainingWithoutSnapshot: number;
  queuedForAi: number;
  paused: boolean;
  detectedUsername?: string;
  summary: string;
  errors: string[];
  cleanup?: NativeCleanupSummary;
}

export interface NativeCleanupSummary {
  cancelled: number;
  retained: number;
  pending: number;
  stopped?: boolean;
}

export interface BackfillSnapshotsResponse {
  fetched: number;
  unavailable: number;
  remaining: number;
  paused: boolean;
  cancelled?: boolean;
  summary: string;
  errors: string[];
}

export interface PiggybackBookmarkPayload {
  topicId: number;
  postNumber: number;
  postId?: number;
  url: string;
  title: string;
  author: string;
  discourseCategory: string;
  discourseTags: string[];
  excerpt: string;
  note?: string;
  isPrivateMessage?: boolean;
  postCreatedAt?: number;
  createdAt: number;
  cookedHtml?: string;
  fetchStatus?: 'ok' | 'deleted' | 'forbidden';
}

export interface SyncRunResponse {
  ok: boolean;
  pushedCount: number;
  pulledCount: number;
  conflictCount?: number;
  quarantinedCount?: number;
  message: string;
}

export interface AliveCheckResponse {
  checked: number;
  results: Record<string, AliveStatus>;
}

export interface ArchiveImagesResult {
  ok: boolean;
  bookmarkId: string;
  totalFound: number;
  saved: number;
  reused: number;
  skipped: number;
  failed: number;
  totalBytes: number;
  rateLimited?: boolean;
  quotaExceeded?: boolean;
  errors: string[];
}

export type CheckFloorUpdateResponse =
  | { ok: true; candidate: SnapshotUpdateCandidate }
  | {
      ok: false;
      status:
        | 'deleted'
        | 'forbidden'
        | 'mismatch'
        | 'missing-floor'
        | 'empty'
        | 'size-limit'
        | 'rate-limit'
        | 'challenge'
        | 'network'
        | 'unauthorized'
        | 'not-found';
      message: string;
      canOpenOriginal?: boolean;
      paused?: boolean;
    };

export interface ProtocolMap {
  saveBookmark(data: SaveBookmarkPayload): SaveBookmarkResponse;
  checkFloorSnapshotUpdate(data: {
    bookmarkId: string;
    requestId?: string;
  }): CheckFloorUpdateResponse;
  cancelFloorSnapshotUpdate(data: { requestId: string }): { cancelled: boolean };
  applyFloorSnapshotUpdate(data: { candidate: SnapshotUpdateCandidate }): ApplySnapshotUpdateResult;
  removeBookmark(data: { bookmarkId: string }): { ok: boolean };
  restoreBookmark(data: { bookmarkId: string }): { ok: boolean };
  getBookmarkStatuses(data: { topicId: number; postNumbers: number[] }): Record<number, boolean>;
  enqueueAiClassify(data: { bookmarkIds: string[]; mode: 'auto' | 'review' }): { queued: number };
  processAiQueue(): { processed: number };
  importNativeBookmarks(data: {
    baseOrigin: string;
    username?: string;
    mode?: 'full' | 'incremental';
    action?: 'scan' | 'confirm' | 'discard';
    fetchFullSnapshots?: boolean;
    maxSnapshots?: number;
    importAsRead?: boolean;
    triggerAi: boolean;
  }): ImportNativeResponse;
  readForumAccount(data: { origin: string }): {
    state: 'found' | 'unknown' | 'challenge' | 'signed-out';
    username?: string;
    documentSession?: string;
  };
  readOpenFloor(data: {
    documentSession: string;
    username: string;
    topicId: number;
    postNumber: number;
  }): SaveBookmarkPayload | null;
  detectDiscourseUser(data: { baseOrigin: string }): {
    source?: 'page' | 'api';
    ok: boolean;
    username: string | null;
    error?: string;
  };
  setNativeCleanup(data: { enabled: boolean; origin?: string; username?: string }): void;
  readNativeCleanupBaseline(data: { session: string; origin: string; username: string }): number;
  processNativeCleanupCandidate(data: {
    session: string;
    origin: string;
    username: string;
    target: NativeCleanupTarget;
    dispatch: string;
  }): NativeCleanupForumResult;
  authorizeNativeCleanupDispatch(data: { dispatch: string }): boolean;
  backfillMissingSnapshots(data?: {
    baseOrigin?: string;
    maxCount?: number;
    continuous?: boolean;
    retryId?: string;
    fromOpenPage?: boolean;
    triggerAi?: boolean;
  }): BackfillSnapshotsResponse;
  stopNativeBookmarkSync(data?: { reason?: 'pause' | 'cancel' }): { stopped: boolean };
  getNativeSyncProgress(): NativeImportProgress | null;
  resumeNativeSync(): BackfillSnapshotsResponse;
  startBatchSnapshotMaintenance(data: {
    scope: BatchSnapshotScope;
    scopeLabel?: string;
    bookmarkIds: string[];
    mode?: 'new' | 'resume' | 'retry-failed';
  }): BatchSnapshotJobState;
  pauseBatchSnapshotMaintenance(): { paused: boolean; state: BatchSnapshotJobState | null };
  resumeBatchSnapshotMaintenance(): BatchSnapshotJobState | null;
  cancelBatchSnapshotMaintenance(): { cancelled: boolean; state: BatchSnapshotJobState | null };
  getBatchSnapshotJobState(): BatchSnapshotJobState | null;
  clearBatchSnapshotJobState(): { cleared: boolean };
  runPiggybackSync(data: { session: string }): void;
  readPiggybackJson(data: { session: string; url: string; username?: string }): {
    status: number;
    body: string;
    contentType: string | null;
    retryAfter: string | null;
    cfMitigated: string | null;
  };
  testLlmConnection(data: {
    baseUrl: string;
    apiKey: string;
    model: string;
    timeoutMs?: number;
    disableThinking?: boolean;
  }): {
    ok: boolean;
    latencyMs?: number;
    endpoint?: string;
    thinkingDisabled?: boolean;
    error?: string;
  };
  runSync(data: { direction: 'push' | 'pull' | 'merge' }): SyncRunResponse;
  testSyncConnection(data: { sync: SyncConfig }): SyncConnectionTestResult;
  discoverGistSyncTargets(data: { token: string }): {
    ok: boolean;
    gists: DiscoveredGistItem[];
    error?: string;
  };
  notifyCloudSyncDirty(data?: { reason?: string }): { ok: boolean };
  triggerCloudSyncIfStale(): { triggered: boolean };
  getCloudSyncState(): SyncRuntimeState;
  checkAliveStatuses(data: { bookmarkIds: string[] }): AliveCheckResponse;
  openSidePanel(): { ok: boolean };
  openBackgroundTabs(data: { urls: string[] }): { opened: number };
  openFullPage(data?: {
    bookmarkId?: string;
    view?: 'all' | 'starred' | 'unread' | 'review' | 'broken' | 'trash';
    settingsTab?:
      | 'general'
      | 'reading'
      | 'review'
      | 'folders'
      | 'tags'
      | 'llm'
      | 'rules'
      | 'import'
      | 'sync'
      | 'help';
    settingsSection?: 'conflicts';
    onboarding?: boolean;
  }): { ok: boolean };
  fetchImageProxy(data: { url: string }): {
    ok: boolean;
    dataUrl?: string;
    error?: string;
  };
  archiveBookmarkImages(data: {
    bookmarkId: string;
    urls?: string[];
    trigger?: 'manual' | 'auto';
    forceRetry?: boolean;
  }): ArchiveImagesResult;
  removeBookmarkMedia(data: { bookmarkId: string; normalizedUrl?: string }): {
    ok: boolean;
    removedMappings: number;
    freedAssets: number;
    freedBytes: number;
  };
  clearAllMediaAssets(data?: { alsoClearRemote?: boolean }): {
    ok: boolean;
    freedAssets: number;
    freedBytes: number;
    remoteDeleted?: number;
    remoteFailed?: number;
    remoteError?: string;
  };
  pruneRemoteUnreferencedMedia(): {
    ok: boolean;
    unsupported?: boolean;
    deleted: number;
    failed?: number;
    error?: string;
  };
  gcOrphanMedia(): {
    ok: boolean;
    removedMappings: number;
    removedAssets: number;
    freedBytes: number;
  };
}

export const { sendMessage, onMessage } = defineExtensionMessaging<ProtocolMap>();
