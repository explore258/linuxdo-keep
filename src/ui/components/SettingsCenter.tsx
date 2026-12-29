import { useLiveQuery } from 'dexie-react-hooks';
import {
  Activity,
  BookOpen,
  Cloud,
  Download,
  Filter,
  FolderCog,
  HardDrive,
  HelpCircle,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Square,
  Tag,
  Trash2,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { browser } from 'wxt/browser';
import { isLlmConfigured } from '@/core/ai/client';
import { vaultDb } from '@/core/db';
import {
  applyAiSuggestionsBatch,
  applyAiSuggestionToBookmark,
  clearAllSnapshots,
  createFolder,
  deleteEmptyFolders,
  deleteTagsFromAllBookmarks,
  emptyTrash,
  mergeOrDeleteFolder,
  purgeExpiredTrash,
  renameOrMergeTag,
  reorderFolders,
  updateFolder,
} from '@/core/db/repository';
import { sendMessage } from '@/core/messaging/protocol';
import { appendIgnoredNativeBookmarkIds, patchSettings, saveSettings } from '@/core/settings/store';
import {
  buildSanitizedBackupPayload,
  exportBookmarksToCsv,
  exportBookmarksToObsidianMarkdown,
  mergeBackupPayload,
  type VaultBackupPayload,
} from '@/core/sync/exporter';
import { nativeKey } from '@/core/sync/native-migration';
import type {
  AiTagMode,
  AppSettings,
  BookmarkRecord,
  FolderIconKey,
  LocalRule,
  NativeBookmarkSyncConfig,
  NativeImportProgress,
} from '@/types';
import { AiReviewTable } from '@/ui/components/AiReviewTable';
import { FolderManagerPanel } from '@/ui/components/FolderManagerPanel';
import { HelpCenterPanel } from '@/ui/components/HelpCenterPanel';
import { TagManagerPanel } from '@/ui/components/TagManagerPanel';
import { Badge, Button, Input } from '@/ui/components/ui/primitives';
import { VaultLogo } from '@/ui/components/VaultLogo';
import { useAppSettings, useVaultFolders, useVaultLibrary } from '@/ui/hooks/useVaultData';
import { cn, formatBytes, TRASH_RETENTION_OPTIONS } from '@/ui/lib/utils';

export type SettingsTabKey =
  'review' | 'folders' | 'tags' | 'llm' | 'rules' | 'import' | 'sync' | 'help';

export interface SettingsCenterProps {
  mode: 'page' | 'modal';
  initialTab?: SettingsTabKey;
  onClose?: () => void;
  onSettingsSaved?: (next: AppSettings) => void;
}

function triggerDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const DEFAULT_GRANTED_HOSTS = new Set(['linux.do', 'localhost', '127.0.0.1']);

/** 在用户点击「测试/保存」手势内按需申请目标 API 域名的可选主机权限，彻底避免无 CORS 头中转站 Failed to fetch */
async function ensureHostPermissionForUrl(
  rawUrl: string,
): Promise<'granted' | 'denied' | 'skipped'> {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'skipped';
    if (DEFAULT_GRANTED_HOSTS.has(parsed.hostname.toLowerCase())) return 'granted';
    const permsApi = browser.permissions;
    if (!permsApi?.contains || !permsApi?.request) return 'skipped';

    const originPattern = `${parsed.origin}/*`;
    const alreadyGranted = await permsApi.contains({ origins: [originPattern] });
    if (alreadyGranted) return 'granted';

    const granted = await permsApi.request({ origins: [originPattern] });
    return granted ? 'granted' : 'denied';
  } catch {
    return 'skipped';
  }
}

export function SettingsCenter({
  mode,
  initialTab = 'review',
  onClose,
  onSettingsSaved,
}: SettingsCenterProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabKey>(initialTab);
  const { settings, setSettings, loaded: settingsLoaded } = useAppSettings();
  const { bookmarks, trashBookmarks, stats } = useVaultLibrary(activeTab === 'sync');
  const folders = useVaultFolders();

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const [notice, setNotice] = useState<string | null>(null);
  const [testingLlm, setTestingLlm] = useState(false);
  const [llmTestResult, setLlmTestResult] = useState<{
    ok: boolean;
    message: string;
    endpoint?: string;
  } | null>(null);

  const [importOrigin, setImportOrigin] = useState('https://linux.do');
  const [importUsername, setImportUsername] = useState('');
  const [nativeFormSynced, setNativeFormSynced] = useState(false);
  const [accountResult, setAccountResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [detectingUser, setDetectingUser] = useState(false);
  const [importing, setImporting] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [nativeProgress, setNativeProgress] = useState<NativeImportProgress | null>(null);

  // 将持久化保存的原生书签站点与用户名同步到输入框（仅初始化一次，避免覆盖用户正在键入的内容）
  useEffect(() => {
    if (!settingsLoaded || nativeFormSynced) return;
    setImportOrigin(settings.nativeSync.baseOrigin || 'https://linux.do');
    setImportUsername(settings.nativeSync.username || '');
    setNativeFormSynced(true);
  }, [
    settingsLoaded,
    nativeFormSynced,
    settings.nativeSync.baseOrigin,
    settings.nativeSync.username,
  ]);

  // 订阅后台原生书签同步/补抓实时进度（弹窗关闭重开也能恢复实时进度）
  useEffect(() => {
    const PROGRESS_KEY = 'dokeep_native_import_progress_v1';
    void sendMessage('getNativeSyncProgress', undefined)
      .then((p) => {
        if (p) setNativeProgress(p);
      })
      .catch(() => undefined);

    const onChanged = (changes: Record<string, { newValue?: unknown }>, areaName: string) => {
      if (areaName !== 'local' || !changes[PROGRESS_KEY]) return;
      const next = changes[PROGRESS_KEY]?.newValue as NativeImportProgress | undefined;
      if (next) setNativeProgress(next);
    };
    browser.storage?.onChanged?.addListener(onChanged);
    return () => {
      browser.storage?.onChanged?.removeListener(onChanged);
    };
  }, []);

  const taskKey = nativeKey(
    importOrigin.trim() || 'https://linux.do',
    importUsername.trim() || settings.nativeSync.username,
  );
  const scan = useLiveQuery(() => vaultDb.nativeTasks.get(taskKey), [taskKey]);
  const delta = useLiveQuery(() => vaultDb.nativeTasks.get(`${taskKey}:delta`), [taskKey]);
  const ignored = useLiveQuery(() => vaultDb.nativeIgnored.toCollection().primaryKeys(), []) ?? [];
  const ignoredCount = new Set([...ignored, ...settings.nativeSync.ignoredBookmarkIds]).size;
  const nativeBusy = importing || backfilling || !!nativeProgress?.running;
  const pendingScan = !!scan && scan.phase !== 'done';
  const [batchSize, setBatchSize] = useState(10);
  const [scope, setScope] = useState('snapshots');
  const [aiSubmitting, setAiSubmitting] = useState(false);
  const nativeItems = useMemo(
    () => bookmarks.filter((b) => b.source === 'native-import' || b.source === 'native-sync'),
    [bookmarks],
  );
  const candidates = nativeItems
    .filter(
      (b) =>
        !b.snapshotBackfillFailed &&
        (b.aiStatus === 'skipped' || b.aiStatus === 'failed') &&
        (scope === 'all' || b.hasSnapshot),
    )
    .slice(0, batchSize);
  const failures = bookmarks.filter((b) => b.snapshotBackfillFailed && !b.hasSnapshot);
  const queueMigration = async () => {
    if (!isLlmConfigured(settings.llm)) {
      flash('请先在模型设置中配置 AI');
      return;
    }
    setAiSubmitting(true);
    try {
      const { queued } = await sendMessage('enqueueAiClassify', {
        bookmarkIds: candidates.map((b) => b.id),
        mode: 'review',
      });
      flash(`已提交 ${queued} 篇，请在 AI 待审核中查看建议`);
    } finally {
      setAiSubmitting(false);
    }
  };
  const missingSnapshotCount = useMemo(
    () =>
      bookmarks.filter(
        (b) =>
          !b.hasSnapshot &&
          !b.snapshotBackfillFailed &&
          b.aliveStatus !== 'deleted' &&
          b.aliveStatus !== 'forbidden',
      ).length,
    [bookmarks],
  );

  const [checkingAlive, setCheckingAlive] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const [ruleName, setRuleName] = useState('');
  const [ruleCat, setRuleCat] = useState('');
  const [rulePattern, setRulePattern] = useState('');
  const [ruleTargetFolder, setRuleTargetFolder] = useState('tools');
  const [ruleTags, setRuleTags] = useState('');
  const [ruleSkipAi, setRuleSkipAi] = useState(true);

  const reviewItems = bookmarks.filter((b) => b.aiStatus === 'review' && b.aiSuggestion);

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 4000);
  };

  const handleSaveSettings = async () => {
    await ensureHostPermissionForUrl(settings.llm.baseUrl);
    const saved = await saveSettings(settings);
    setSettings(saved);
    onSettingsSaved?.(saved);
    flash('配置已安全保存到本地扩展存储');
  };

  const handleTestLlm = async () => {
    setTestingLlm(true);
    setLlmTestResult(null);
    try {
      const perm = await ensureHostPermissionForUrl(settings.llm.baseUrl);
      const res = await sendMessage('testLlmConnection', {
        baseUrl: settings.llm.baseUrl,
        apiKey: settings.llm.apiKey,
        model: settings.llm.model,
        timeoutMs: settings.llm.timeoutMs,
        disableThinking: settings.llm.disableThinking,
      });
      if (res.ok) {
        const fastTag = res.thinkingDisabled ? ' · 已关闭深度思考' : '';
        const msg = `模型连通成功（延迟 ${res.latencyMs ?? 0} ms${fastTag}）`;
        setLlmTestResult({ ok: true, message: msg, endpoint: res.endpoint });
        flash(msg);
      } else {
        const permHint =
          perm === 'denied' && /failed to fetch/i.test(res.error ?? '')
            ? '（未授予该域名访问权限，请允许浏览器权限弹窗后重试）'
            : '';
        const msg = `模型连通失败：${res.error}${permHint}`;
        setLlmTestResult({ ok: false, message: msg, endpoint: res.endpoint });
        flash(msg);
      }
    } catch (err) {
      const raw = (err as Error).message || '未知异常';
      const friendly = /context invalidated|receiving end does not exist|message port closed/i.test(
        raw,
      )
        ? '扩展刚完成更新或重载，请按 F5 刷新当前页面后再点「测试连通性」'
        : raw;
      const msg = `模型连通失败：${friendly}`;
      setLlmTestResult({ ok: false, message: msg });
      flash(msg);
    } finally {
      setTestingLlm(false);
    }
  };

  const handleApproveReview = async (
    bookmark: BookmarkRecord,
    opts: { allowCreateFolder: boolean; overrideFolderId?: string },
  ) => {
    if (!bookmark.aiSuggestion) return;
    await applyAiSuggestionToBookmark(bookmark.id, bookmark.aiSuggestion, opts);
  };

  const handleApproveAllReview = async (
    items: BookmarkRecord[],
    overrides: Record<string, string>,
  ) => {
    const res = await applyAiSuggestionsBatch(
      items.map((item) => item.id),
      {
        allowCreateFolder: true,
        folderOverrides: overrides,
      },
    );
    const createdText =
      res.createdFolders.length > 0 ? `（新建分类：${res.createdFolders.join('、')}）` : '';
    flash(`已批量采纳 ${res.appliedCount} 条 AI 建议${createdText}`);
  };

  const handleRenameOrMergeTag = async (sourceTag: string, targetTag: string) => {
    const res = await renameOrMergeTag(sourceTag, targetTag);
    if (res.updatedBookmarks === 0) return;
    flash(
      res.merged
        ? `已将 #${sourceTag} 合并到 #${res.targetTag}（更新 ${res.updatedBookmarks} 篇收藏）`
        : `已将 #${sourceTag} 重命名为 #${res.targetTag}（更新 ${res.updatedBookmarks} 篇收藏）`,
    );
  };

  const handleDeleteTags = async (tags: string[]) => {
    const res = await deleteTagsFromAllBookmarks(tags);
    if (res.updatedBookmarks === 0) return;
    flash(`已移除 ${res.removedTags} 个标签（影响 ${res.updatedBookmarks} 篇收藏）`);
  };

  const handleCreateFolderManaged = async (input: {
    name: string;
    description: string;
    icon: FolderIconKey;
  }) => {
    const created = await createFolder(input.name, input.description, undefined, input.icon);
    flash(`已新建分类「${created.name}」`);
  };

  const handleUpdateFolderManaged = async (
    folderId: string,
    patch: { name?: string; description?: string; icon?: FolderIconKey },
  ) => {
    const updated = await updateFolder(folderId, patch);
    flash(`已更新分类「${updated.name}」`);
  };

  const handleReorderFoldersManaged = async (orderedFolderIds: string[]) => {
    await reorderFolders(orderedFolderIds);
    flash('分类排序已保存');
  };

  const handleMergeOrDeleteFolderManaged = async (
    sourceFolderId: string,
    targetFolderId: string,
    actionType: 'merge' | 'delete',
  ) => {
    const res = await mergeOrDeleteFolder(sourceFolderId, targetFolderId);

    const affectedRules = settings.rules.filter((r) => r.targetFolderId === sourceFolderId).length;
    if (affectedRules > 0) {
      const next = await saveSettings({
        ...settings,
        rules: settings.rules.map((r) =>
          r.targetFolderId === sourceFolderId ? { ...r, targetFolderId } : r,
        ),
      });
      setSettings(next);
      onSettingsSaved?.(next);
    }
    if (ruleTargetFolder === sourceFolderId) {
      setRuleTargetFolder(targetFolderId);
    }

    const detailParts: string[] = [];
    if (res.movedBookmarks > 0) detailParts.push(`迁移 ${res.movedBookmarks} 篇收藏`);
    if (affectedRules > 0) detailParts.push(`同步改绑 ${affectedRules} 条前置规则`);
    const detail = detailParts.length > 0 ? `（${detailParts.join('，')}）` : '';

    flash(
      actionType === 'merge'
        ? `已将「${res.sourceName}」合并到「${res.targetName}」${detail}`
        : `已删除分类「${res.sourceName}」${detail}`,
    );
  };

  const handleDeleteEmptyFoldersManaged = async (folderIds: string[]) => {
    const res = await deleteEmptyFolders(folderIds);
    if (res.deletedCount > 0) {
      flash(`已清理 ${res.deletedCount} 个空闲分类`);
    }
  };

  const handleDismissReview = async (bookmarkId: string) => {
    await vaultDb.bookmarks.update(bookmarkId, {
      aiStatus: 'skipped',
      aiSuggestion: undefined,
      updatedAt: Date.now(),
    });
  };

  const handleAddRule = async () => {
    if (!ruleName.trim()) {
      flash('请填写规则名称');
      return;
    }
    const newRule: LocalRule = {
      id: `rule_${crypto.randomUUID().slice(0, 8)}`,
      name: ruleName.trim(),
      enabled: true,
      matchCategory: ruleCat.trim() || undefined,
      titlePattern: rulePattern.trim() || undefined,
      targetFolderId: ruleTargetFolder,
      addTags: ruleTags
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean),
      skipAi: ruleSkipAi,
    };
    const next = await saveSettings({
      ...settings,
      rules: [...settings.rules, newRule],
    });
    setSettings(next);
    onSettingsSaved?.(next);
    setRuleName('');
    setRuleCat('');
    setRulePattern('');
    setRuleTags('');
    flash('前置规则已添加');
  };

  const handleDeleteRule = async (id: string) => {
    const next = await saveSettings({
      ...settings,
      rules: settings.rules.filter((r) => r.id !== id),
    });
    setSettings(next);
    onSettingsSaved?.(next);
  };

  const handlePatchNativeSync = async (patch: Partial<NativeBookmarkSyncConfig>) => {
    const nextNativeSync: NativeBookmarkSyncConfig = {
      ...settings.nativeSync,
      ...patch,
    };
    const optimistic: AppSettings = {
      ...settings,
      nativeSync: nextNativeSync,
    };
    setSettings(optimistic);
    onSettingsSaved?.(optimistic);
    const saved = await patchSettings({
      nativeSync: nextNativeSync,
    });
    setSettings(saved);
    onSettingsSaved?.(saved);
  };

  const handleDetectNativeUser = async () => {
    setDetectingUser(true);
    setAccountResult(null);
    try {
      const origin = importOrigin.trim() || 'https://linux.do';
      const res = await sendMessage('detectDiscourseUser', { baseOrigin: origin });
      if (res.ok && res.username) {
        setImportOrigin(new URL(origin).origin);
        setImportUsername(res.username);
        setAccountResult({
          ok: true,
          message: `已从${res.source === 'page' ? '论坛页面' : '论坛接口'}识别 @${res.username}，请核对后再扫描。`,
        });
      } else
        setAccountResult({ ok: false, message: res.error || '未能识别账号，请确认论坛登录状态。' });
    } catch {
      setAccountResult({ ok: false, message: '无法连接扩展后台，请重新打开设置页。' });
    } finally {
      setDetectingUser(false);
    }
  };

  const handleImportNative = async (
    mode: 'full' | 'incremental' = 'full',
    action?: 'confirm' | 'scan' | 'discard',
  ) => {
    const origin = importOrigin.trim() || 'https://linux.do';
    const username = importUsername.trim();
    setImporting(true);
    try {
      const res = await sendMessage('importNativeBookmarks', {
        baseOrigin: origin,
        username: username || (action === 'scan' ? '' : undefined),
        mode,
        action,
        fetchFullSnapshots: settings.nativeSync.fetchFullSnapshots,
        maxSnapshots: settings.nativeSync.maxSnapshotsPerRun,
        importAsRead: settings.nativeSync.importAsRead,
        triggerAi: settings.nativeSync.triggerAiOnSync,
      });
      if (res.detectedUsername && !username) {
        setImportUsername(res.detectedUsername);
      }
      if (res.errors.length > 0) {
        flash(`${res.summary}（提示：${res.errors.join('；')}）`);
      } else {
        flash(res.summary);
      }
    } finally {
      setImporting(false);
    }
  };

  const handleBackfillSnapshots = async (continuous = false, retryId?: string) => {
    const origin = importOrigin.trim() || settings.nativeSync.baseOrigin || 'https://linux.do';
    setBackfilling(true);
    try {
      const res = await sendMessage('backfillMissingSnapshots', {
        baseOrigin: origin,
        maxCount: settings.nativeSync.maxSnapshotsPerRun,
        continuous,
        retryId,
      });
      if (res.errors.length > 0) {
        flash(`${res.summary}（提示：${res.errors.join('；')}）`);
      } else {
        flash(res.summary);
      }
    } finally {
      setBackfilling(false);
    }
  };

  const handleStopNativeSync = async () => {
    await sendMessage('stopNativeBookmarkSync', undefined);
    flash('已请求安全停止，当前已完成条目均已落库保留');
  };

  const handleCheckAlive = async () => {
    const targets = bookmarks.slice(0, 20).map((b) => b.id);
    if (targets.length === 0) return;
    setCheckingAlive(true);
    try {
      const res = await sendMessage('checkAliveStatuses', { bookmarkIds: targets });
      const deletedCount = Object.values(res.results).filter((s) => s === 'deleted').length;
      const forbiddenCount = Object.values(res.results).filter((s) => s === 'forbidden').length;
      flash(
        `已完成低频巡检 ${res.checked} 条：404 已删 ${deletedCount} 条，无权限 ${forbiddenCount} 条`,
      );
    } finally {
      setCheckingAlive(false);
    }
  };

  const handleExportJson = async (includeSnapshots: boolean) => {
    const payload = await buildSanitizedBackupPayload({
      settings,
      includeSnapshots,
      includeTrashed: false,
    });
    const filename = `dokeep-backup-${new Date().toISOString().slice(0, 10)}.json`;
    triggerDownload(filename, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
    flash('已导出脱敏 JSON 备份（所有 API Key 与同步密钥均已自动剔除）');
  };

  const handleExportCsv = () => {
    const csv = exportBookmarksToCsv(bookmarks, folders);
    triggerDownload(
      `dokeep-${new Date().toISOString().slice(0, 10)}.csv`,
      csv,
      'text/csv;charset=utf-8',
    );
  };

  const handleExportObsidian = async () => {
    const md = await exportBookmarksToObsidianMarkdown(bookmarks, folders);
    triggerDownload(
      `dokeep-obsidian-${new Date().toISOString().slice(0, 10)}.md`,
      md,
      'text/markdown;charset=utf-8',
    );
  };

  const handleImportJsonFile = async (file: File) => {
    try {
      const text = await file.text();
      const payload = JSON.parse(text) as VaultBackupPayload;
      const res = await mergeBackupPayload(payload);
      flash(
        `合并导入成功：收藏 ${res.importedBookmarks} 条，分类 ${res.importedFolders} 个，快照 ${res.importedSnapshots} 份`,
      );
    } catch (err) {
      flash(`备份解析失败：${(err as Error).message}`);
    }
  };

  const handleRunSync = async (direction: 'push' | 'pull' | 'merge') => {
    setSyncing(true);
    try {
      const saved = await saveSettings(settings);
      onSettingsSaved?.(saved);
      const res = await sendMessage('runSync', { direction });
      flash(res.message);
    } finally {
      setSyncing(false);
    }
  };

  const tabs: Array<{ key: SettingsTabKey; label: string; icon: typeof Sparkles; badge?: number }> =
    [
      { key: 'review', label: 'AI 审核台', icon: Sparkles, badge: reviewItems.length },
      { key: 'folders', label: '分类管理', icon: FolderCog },
      { key: 'tags', label: '标签管理', icon: Tag },
      { key: 'llm', label: '模型与隐私', icon: ShieldCheck },
      { key: 'rules', label: '前置规则', icon: Filter },
      { key: 'import', label: '导入与巡检', icon: Activity },
      { key: 'sync', label: '同步与空间', icon: Cloud },
      { key: 'help', label: '使用帮助', icon: HelpCircle },
    ];

  const isModal = mode === 'modal';
  const appVersion = (() => {
    try {
      const manifest = (
        globalThis as unknown as {
          chrome?: { runtime?: { getManifest?: () => { version?: string } } };
        }
      ).chrome?.runtime?.getManifest?.();
      return manifest?.version ?? '1.3.0';
    } catch {
      return '1.3.0';
    }
  })();

  return (
    <div
      className={cn(
        'flex flex-col text-[var(--text-primary)]',
        isModal ? 'h-full min-h-0 bg-[var(--bg-canvas)]' : 'min-h-screen bg-[var(--bg-canvas)]',
      )}
    >
      {/* 顶栏 + 标签导航 */}
      <div
        className={cn(
          'shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-base)]',
          isModal ? 'px-6 pt-5 pb-3' : 'px-6 pt-8 pb-3',
        )}
      >
        <div className={cn(!isModal && 'mx-auto max-w-4xl')}>
          <header className="flex flex-wrap items-center justify-between gap-4 pb-4">
            <div className="flex items-center gap-3">
              <VaultLogo className={isModal ? 'h-8 w-8' : 'h-10 w-10'} />
              <div>
                <div className="flex items-center gap-2">
                  <h1 className={cn('font-bold tracking-tight', isModal ? 'text-base' : 'text-lg')}>
                    DoKeep 管理中心
                  </h1>
                  <Badge tone="neutral">v{appVersion}</Badge>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  本地优先 · 约束式 AI 分类 · 隐私板块脱敏 · 防失效离线快照
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 text-xs">
              {!isModal && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void sendMessage('openFullPage', undefined)}
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  打开独立阅读库
                </Button>
              )}
              <Badge tone="teal">收藏 {stats.bookmarkCount}</Badge>
              <Badge tone="neutral">
                快照 {stats.snapshotCount} ({formatBytes(stats.snapshotCompressedBytes)})
              </Badge>
              {stats.pendingAiCount > 0 && (
                <Badge tone="indigo">AI 排队中 {stats.pendingAiCount}</Badge>
              )}
              {isModal && onClose && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="关闭设置弹窗"
                  onClick={onClose}
                  className="ml-1"
                >
                  <X className="h-4 w-4" />
                </Button>
              )}
            </div>
          </header>

          <nav className="flex flex-wrap gap-1.5">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  data-testid={`tab-${tab.key}`}
                  onClick={() => setActiveTab(tab.key)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors duration-120 ease-out cursor-pointer',
                    active
                      ? 'bg-[var(--accent)] text-white'
                      : 'text-[var(--text-secondary)] hover:bg-slate-200/60 dark:hover:bg-white/[0.06]',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                  {tab.badge ? (
                    <span className="rounded-full bg-amber-400 px-1.5 py-0.2 text-[10px] font-bold text-slate-950">
                      {tab.badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>
        </div>
      </div>

      {/* 主体滚动区 */}
      <div className={cn('min-h-0 flex-1 overflow-y-auto px-6 py-5')}>
        <div className={cn(!isModal && 'mx-auto max-w-4xl')}>
          {notice && (
            <div
              data-testid="options-notice"
              className="mb-5 rounded-xl border border-teal-500/30 bg-teal-50 px-4 py-2.5 text-xs font-medium text-teal-900 dark:bg-teal-500/15 dark:text-teal-200"
            >
              {notice}
            </div>
          )}

          {/* Tab 1: AI 审核台 */}
          {activeTab === 'review' && (
            <section className="space-y-4">
              <AiReviewTable
                items={reviewItems}
                folders={folders}
                onApprove={handleApproveReview}
                onApproveAll={handleApproveAllReview}
                onDismiss={handleDismissReview}
              />
            </section>
          )}

          {/* Tab 2: 分类管理 */}
          {activeTab === 'folders' && (
            <section className="space-y-4">
              <FolderManagerPanel
                folders={folders}
                bookmarks={bookmarks}
                trashBookmarks={trashBookmarks}
                rules={settings.rules}
                onCreateFolder={handleCreateFolderManaged}
                onUpdateFolder={handleUpdateFolderManaged}
                onReorderFolders={handleReorderFoldersManaged}
                onMergeOrDeleteFolder={handleMergeOrDeleteFolderManaged}
                onDeleteEmptyFolders={handleDeleteEmptyFoldersManaged}
              />
            </section>
          )}

          {/* Tab 3: 标签管理 */}
          {activeTab === 'tags' && (
            <section className="space-y-4">
              <TagManagerPanel
                bookmarks={bookmarks}
                onRenameOrMerge={handleRenameOrMergeTag}
                onDeleteTags={handleDeleteTags}
              />
            </section>
          )}

          {/* Tab 2: 大模型与隐私配置 */}
          {activeTab === 'llm' && (
            <section className="space-y-6">
              <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <h2 className="text-sm font-semibold">OpenAI 兼容大模型接口</h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  支持 OpenAI、DeepSeek、Qwen、GLM、Gemini（兼容端点）、OpenRouter、中转站及本地
                  Ollama。密钥仅保存在本机，绝不随导出泄漏。
                </p>

                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium">Base URL</span>
                    <Input
                      data-testid="llm-base-url"
                      value={settings.llm.baseUrl}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          llm: { ...settings.llm, baseUrl: e.target.value },
                        })
                      }
                      placeholder="https://api.openai.com/v1"
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="font-medium">模型名称 (Model)</span>
                    <Input
                      data-testid="llm-model"
                      value={settings.llm.model}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          llm: { ...settings.llm, model: e.target.value },
                        })
                      }
                      placeholder="gpt-4o-mini / deepseek-chat / qwen2.5:7b"
                    />
                  </label>

                  <label className="space-y-1 text-xs sm:col-span-2">
                    <span className="font-medium">API Key（本地 Ollama 可留空）</span>
                    <Input
                      data-testid="llm-api-key"
                      type="password"
                      value={settings.llm.apiKey}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          llm: { ...settings.llm, apiKey: e.target.value },
                        })
                      }
                      placeholder="sk-..."
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="font-medium">单帖正文最大输入字数（建议 1200~1600）</span>
                    <Input
                      type="number"
                      min={500}
                      max={8000}
                      value={settings.llm.maxInputChars}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          llm: { ...settings.llm, maxInputChars: Number(e.target.value) || 1400 },
                        })
                      }
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="font-medium">批量 AI 并发数（1~5，推荐 3）</span>
                    <Input
                      data-testid="llm-concurrency"
                      type="number"
                      min={1}
                      max={5}
                      value={settings.llm.concurrency ?? 3}
                      onChange={(e) => {
                        const val = Math.min(5, Math.max(1, Number(e.target.value) || 3));
                        setSettings({
                          ...settings,
                          llm: { ...settings.llm, concurrency: val },
                        });
                      }}
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="font-medium">自动落库置信度阈值 (0~1)</span>
                    <Input
                      type="number"
                      step={0.05}
                      min={0.1}
                      max={1}
                      value={settings.llm.confidenceThreshold}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          llm: {
                            ...settings.llm,
                            confidenceThreshold: Number(e.target.value) || 0.7,
                          },
                        })
                      }
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="font-medium">单次请求超时（秒）</span>
                    <Input
                      data-testid="llm-timeout-seconds"
                      type="number"
                      min={10}
                      max={180}
                      value={Math.max(10, Math.round((settings.llm.timeoutMs || 45_000) / 1000))}
                      onChange={(e) => {
                        const sec = Math.min(180, Math.max(10, Number(e.target.value) || 45));
                        setSettings({
                          ...settings,
                          llm: { ...settings.llm, timeoutMs: sec * 1000 },
                        });
                      }}
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="font-medium">AI 标签生成策略</span>
                    <select
                      data-testid="llm-tag-mode"
                      value={settings.llm.aiTagMode}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          llm: {
                            ...settings.llm,
                            aiTagMode: e.target.value as AiTagMode,
                          },
                        })
                      }
                      className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="open">优先复用已有标签，允许适度补充（推荐）</option>
                      <option value="strict">严格仅从已有标签库中选择</option>
                    </select>
                  </label>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-4 text-xs">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      data-testid="llm-disable-thinking"
                      type="checkbox"
                      checked={settings.llm.disableThinking !== false}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          llm: { ...settings.llm, disableThinking: e.target.checked },
                        })
                      }
                    />
                    关闭深度思考（推荐 DeepSeek / 推理模型开启，响应快数倍且省 Token）
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.autoClassifyOnSave}
                      onChange={(e) =>
                        setSettings({ ...settings, autoClassifyOnSave: e.target.checked })
                      }
                    />
                    收藏时自动异步触发 AI 分类
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.autoCaptureSnapshot}
                      onChange={(e) =>
                        setSettings({ ...settings, autoCaptureSnapshot: e.target.checked })
                      }
                    />
                    自动保存 gzip 离线 Markdown 快照
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.showSnapshotImages}
                      onChange={(e) =>
                        setSettings({ ...settings, showSnapshotImages: e.target.checked })
                      }
                    />
                    阅读快照时自动渲染在线图片（关闭可切为无图极速模式）
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      data-testid="setting-auto-mark-read"
                      type="checkbox"
                      checked={settings.autoMarkReadOnOpen}
                      onChange={(e) =>
                        setSettings({ ...settings, autoMarkReadOnOpen: e.target.checked })
                      }
                    />
                    精读停留 3 秒或打开原帖时自动标为已读
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      data-testid="setting-show-sidebar-nav"
                      type="checkbox"
                      checked={settings.showSidebarNavEntry !== false}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        const optimistic = { ...settings, showSidebarNavEntry: checked };
                        setSettings(optimistic);
                        onSettingsSaved?.(optimistic);
                        void patchSettings({ showSidebarNavEntry: checked }).then((saved) => {
                          setSettings(saved);
                          onSettingsSaved?.(saved);
                        });
                      }}
                    />
                    在 Linux.do 左侧导航栏「我的消息」下方显示 DoKeep 快捷入口
                  </label>
                </div>

                <div className="mt-5 flex items-center gap-2">
                  <Button variant="primary" onClick={() => void handleSaveSettings()}>
                    保存模型与隐私设置
                  </Button>
                  <Button
                    variant="outline"
                    disabled={testingLlm}
                    onClick={() => void handleTestLlm()}
                  >
                    {testingLlm ? '测试中…' : '测试连通性'}
                  </Button>
                </div>

                {llmTestResult && (
                  <div
                    data-testid="llm-test-result"
                    className={cn(
                      'mt-3 rounded-xl border px-3 py-2 text-xs leading-relaxed',
                      llmTestResult.ok
                        ? 'border-emerald-500/30 bg-emerald-50/90 text-emerald-800 dark:bg-emerald-500/12 dark:text-emerald-200'
                        : 'border-rose-500/30 bg-rose-50/90 text-rose-800 dark:bg-rose-500/12 dark:text-rose-200',
                    )}
                  >
                    <div className="font-medium">{llmTestResult.message}</div>
                    {llmTestResult.endpoint && (
                      <div className="mt-0.5 break-all font-mono text-[11px] opacity-75">
                        请求端点：{llmTestResult.endpoint}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <h2 className="text-sm font-semibold">隐私板块保护防线</h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  命中以下高权限/私密板块时，自动阻止正文发送到第三方云端模型。
                </p>

                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="space-y-1 text-xs sm:col-span-2">
                    <span className="font-medium">隐私板块关键词（逗号分隔）</span>
                    <Input
                      value={settings.privacy.privateCategories.join(', ')}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          privacy: {
                            ...settings.privacy,
                            privateCategories: e.target.value
                              .split(/[,，]+/)
                              .map((s) => s.trim())
                              .filter(Boolean),
                          },
                        })
                      }
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="font-medium">命中后处理策略</span>
                    <select
                      value={settings.privacy.strategy}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          privacy: {
                            ...settings.privacy,
                            strategy: e.target.value as typeof settings.privacy.strategy,
                          },
                        })
                      }
                      className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="title-only">仅发标题与原标签（绝不发正文）</option>
                      <option value="skip">完全跳过 AI 分类</option>
                      <option value="local-only">改走本机 Ollama 模型</option>
                    </select>
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="font-medium">本机 Ollama 地址 & 模型</span>
                    <div className="flex gap-2">
                      <Input
                        value={settings.privacy.localBaseUrl}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            privacy: { ...settings.privacy, localBaseUrl: e.target.value },
                          })
                        }
                        placeholder="http://localhost:11434/v1"
                      />
                      <Input
                        value={settings.privacy.localModel}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            privacy: { ...settings.privacy, localModel: e.target.value },
                          })
                        }
                        placeholder="qwen2.5:7b"
                      />
                    </div>
                  </label>
                </div>
              </div>
            </section>
          )}

          {/* Tab 3: 前置本地规则 */}
          {activeTab === 'rules' && (
            <section className="space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <h2 className="text-sm font-semibold">新增前置本地规则（零 Token 预分类）</h2>
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Input
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                    placeholder="规则名称，例如：羊毛福利直达"
                  />
                  <Input
                    value={ruleCat}
                    onChange={(e) => setRuleCat(e.target.value)}
                    placeholder="匹配板块名（可选），例如：福利羊毛"
                  />
                  <Input
                    value={rulePattern}
                    onChange={(e) => setRulePattern(e.target.value)}
                    placeholder="标题正则（可选），例如：白嫖|免费额度|优惠"
                  />
                  <select
                    value={ruleTargetFolder}
                    onChange={(e) => setRuleTargetFolder(e.target.value)}
                    className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        归入分类：{f.name}
                      </option>
                    ))}
                  </select>
                  <Input
                    value={ruleTags}
                    onChange={(e) => setRuleTags(e.target.value)}
                    placeholder="自动附加标签（逗号分隔）"
                  />
                  <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ruleSkipAi}
                      onChange={(e) => setRuleSkipAi(e.target.checked)}
                    />
                    命中后跳过大模型调用（省钱）
                  </label>
                </div>
                <Button variant="primary" className="mt-4" onClick={() => void handleAddRule()}>
                  <Plus className="h-3.5 w-3.5" />
                  添加规则
                </Button>
              </div>

              <div className="space-y-2">
                {settings.rules.map((rule) => (
                  <div
                    key={rule.id}
                    className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs dark:border-slate-800 dark:bg-slate-900"
                  >
                    <div className="space-y-0.5">
                      <div className="font-semibold">{rule.name}</div>
                      <div className="text-slate-500 dark:text-slate-400">
                        {rule.matchCategory && `板块含「${rule.matchCategory}」 `}
                        {rule.titlePattern && `标题匹配 /${rule.titlePattern}/i `}→{' '}
                        {folders.find((f) => f.id === rule.targetFolderId)?.name ??
                          rule.targetFolderId}
                        {rule.skipAi ? '（免调 AI）' : ''}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => void handleDeleteRule(rule.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                    </Button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Tab 6: 原生书签导入、单向增量同步 & 低频存活巡检 */}
          {activeTab === 'import' && (
            <section className="space-y-4">
              {/* 1. 首次全量导入与单向增量同步 */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                      01　扫描并导入 Linux.do 书签
                    </h2>
                    <p className="mt-1 text-xs text-[var(--text-muted)]">
                      先预览，确认后写入并回查新增。保留本地批注、分类与原站书签。历史导入不会调用
                      AI。
                      <button
                        type="button"
                        className="ml-2 text-[var(--accent-text)] underline"
                        onClick={() => void handleExportJson(true)}
                      >
                        先备份本地收藏
                      </button>
                    </p>
                  </div>
                  <Badge tone="teal">单向只读 · 零风控写操作</Badge>
                </div>

                <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_1fr_auto]">
                  <Input
                    aria-label="Linux.do 站点地址"
                    value={importOrigin}
                    disabled={detectingUser || nativeBusy}
                    onChange={(e) => {
                      setAccountResult(null);
                      setImportOrigin(e.target.value);
                    }}
                    placeholder="https://linux.do"
                  />
                  <Input
                    data-testid="import-username"
                    aria-label="Linux.do 用户名"
                    value={importUsername}
                    disabled={detectingUser || nativeBusy}
                    onChange={(e) => {
                      setAccountResult(null);
                      setImportUsername(e.target.value);
                    }}
                    placeholder="Linux.do 用户名（留空可自动识别）"
                  />
                  <Button
                    data-testid="detect-discourse-user-btn"
                    variant="outline"
                    size="md"
                    disabled={detectingUser || nativeBusy}
                    onClick={() => void handleDetectNativeUser()}
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    {detectingUser ? '识别中…' : '自动识别账号'}
                  </Button>
                </div>

                {accountResult && (
                  <div
                    data-testid="account-diagnostic"
                    role="status"
                    className={cn(
                      'mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs',
                      accountResult.ok
                        ? 'bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                        : 'bg-amber-500/10 text-amber-800 dark:text-amber-200',
                    )}
                  >
                    <span>{accountResult.message}</span>
                    {!accountResult.ok && (
                      <button
                        type="button"
                        className="underline"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(
                              `DoKeep ${appVersion} · 账号识别 · ${accountResult.message.match(/HTTP \d{3}/)?.[0] ?? '无状态码'} · ${accountResult.message.match(/要求验证|正在验证|拒绝访问|不一致|未检测到登录账号|网络连接|登录已失效|不可用|频繁|格式异常|尚未登录/)?.[0] ?? '未完成'}`,
                            );
                            flash('已复制诊断信息，不含用户名和书签');
                          } catch {
                            flash('无法复制，请手动复制上方提示');
                          }
                        }}
                      >
                        复制诊断
                      </button>
                    )}
                  </div>
                )}
                <div className="mt-3.5 space-y-2 text-xs text-[var(--text-secondary)]">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      data-testid="native-import-as-read-toggle"
                      type="checkbox"
                      checked={settings.nativeSync.importAsRead}
                      onChange={(e) =>
                        void handlePatchNativeSync({ importAsRead: e.target.checked })
                      }
                    />
                    <span>
                      首次全量导入的历史书签默认标为「已读」（避免淹没未读待看；增量同步的新增手机书签始终标为未读）
                    </span>
                  </label>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    size="md"
                    data-testid="import-native-full-btn"
                    disabled={nativeBusy || detectingUser}
                    onClick={() =>
                      void handleImportNative(
                        'full',
                        scan?.phase === 'preview' || scan?.phase === 'write' ? 'confirm' : 'scan',
                      )
                    }
                  >
                    {scan?.phase === 'preview'
                      ? '确认导入'
                      : scan?.phase === 'write'
                        ? '继续写入'
                        : scan?.phase === 'scan'
                          ? '继续扫描'
                          : scan?.phase === 'done'
                            ? '重新扫描全部书签'
                            : '扫描并预览'}
                  </Button>
                  {pendingScan && (
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={nativeBusy || detectingUser}
                      onClick={() => void handleImportNative('full', 'discard')}
                    >
                      取消任务，保留已写入收藏
                    </Button>
                  )}
                  {!pendingScan && (
                    <Button
                      data-testid="sync-native-incremental-btn"
                      variant="outline"
                      size="md"
                      disabled={nativeBusy || detectingUser}
                      onClick={() => void handleImportNative('incremental')}
                    >
                      {delta?.phase === 'delta' ? '继续增量同步' : '增量同步新增'}
                    </Button>
                  )}
                  {nativeBusy && (
                    <Button
                      data-testid="stop-native-sync-btn"
                      variant="danger"
                      size="md"
                      onClick={() => void handleStopNativeSync()}
                    >
                      <Square className="h-3 w-3" />
                      安全停止
                    </Button>
                  )}
                </div>
                {scan && (
                  <div
                    data-testid="native-report"
                    className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong>
                        @{importUsername || settings.nativeSync.username} ·{' '}
                        {scan.phase === 'done'
                          ? '历史导入已核对'
                          : scan.phase === 'preview'
                            ? '待确认 · 尚未写入收藏'
                            : scan.phase === 'scan'
                              ? '扫描进度'
                              : '写入进度'}
                      </strong>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() =>
                          triggerDownload(
                            'dokeep-import-report.json',
                            JSON.stringify(
                              {
                                ...scan,
                                paths: undefined,
                                next: undefined,
                                pages: scan.paths.length,
                                failedSnapshots: failures.map((b) => b.id),
                              },
                              null,
                              2,
                            ),
                            'application/json',
                          )
                        }
                      >
                        导出报告
                      </Button>
                    </div>
                    <div className="my-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
                      {Object.entries({
                        已扫描: scan.scanned,
                        [scan.phase === 'preview' ? '预计新增' : '已新增']:
                          scan.phase === 'preview' ? scan.estimated : scan.imported,
                        重复: scan.existing,
                        已忽略: scan.ignored,
                        非帖子: scan.nonPost,
                      }).map(([label, n]) => (
                        <div key={label}>
                          <div className="text-[var(--text-muted)]">{label}</div>
                          <div className="mt-1 text-lg font-semibold tabular-nums">{n}</div>
                        </div>
                      ))}
                    </div>
                    {scan.paths.length} 页 ·{' '}
                    {scan.next ? '尚有下一页' : scan.phase === 'scan' ? '等待重试' : '已到末页'} ·
                    已写入核对 {scan.written} 页
                    {scan.phase === 'done' && delta?.phase === 'done' && delta.finishedAt && (
                      <p className="mt-1">最近一次增量检查新增 {delta.imported} 篇</p>
                    )}
                    {scan.error && (
                      <p className="mt-2 text-rose-500">
                        {scan.error} · 继续时仅重试未完成的页面。
                      </p>
                    )}
                  </div>
                )}
                {delta?.phase === 'delta' && (
                  <p className="mt-2 text-xs text-amber-600">
                    增量核对尚未结束 · 已核对 {delta.paths.length} 页，新增 {delta.imported} 篇。
                    {delta.error} 请继续增量同步。
                  </p>
                )}

                {/* 实时进度与统计反馈卡片 */}
                {nativeProgress && nativeProgress.phase !== 'idle' && (
                  <div
                    data-testid="native-import-progress"
                    className={cn(
                      'mt-4 rounded-xl border p-3 text-xs',
                      nativeProgress.phase === 'error'
                        ? 'border-rose-300/70 bg-rose-50/70 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200'
                        : nativeProgress.phase === 'paused'
                          ? 'border-amber-300/70 bg-amber-50/70 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]',
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-[var(--text-primary)]">
                        {nativeProgress.message}
                      </span>
                      <Badge
                        tone={
                          nativeProgress.running
                            ? 'teal'
                            : ['done', 'preview'].includes(nativeProgress.phase)
                              ? 'emerald'
                              : nativeProgress.phase === 'paused'
                                ? 'amber'
                                : 'rose'
                        }
                      >
                        {nativeProgress.running
                          ? '进行中'
                          : nativeProgress.phase === 'preview'
                            ? '待确认'
                            : nativeProgress.phase === 'done'
                              ? '已完成'
                              : nativeProgress.phase === 'paused'
                                ? '已安全暂停'
                                : '异常'}
                      </Badge>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] opacity-80">
                      {nativeProgress.pagesFetched > 0 && (
                        <span>已翻 {nativeProgress.pagesFetched} 页</span>
                      )}
                      {nativeProgress.mode !== 'backfill' && (
                        <>
                          <span>新增 {nativeProgress.importedCount} 篇</span>
                          <span>跳过已有 {nativeProgress.skippedCount} 篇</span>
                        </>
                      )}
                      {nativeProgress.skippedNonPostCount > 0 && (
                        <span>跳过非帖子 {nativeProgress.skippedNonPostCount} 条</span>
                      )}
                      {nativeProgress.snapshotTotal > 0 && (
                        <span>
                          快照进度{' '}
                          {nativeProgress.snapshotDone + nativeProgress.snapshotFailedCount} /{' '}
                          {nativeProgress.snapshotTotal}
                        </span>
                      )}
                      {nativeProgress.snapshotFailedCount > 0 && (
                        <span>失效/无权限 {nativeProgress.snapshotFailedCount} 篇</span>
                      )}
                    </div>
                    {nativeProgress.snapshotTotal > 0 && (
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                        <div
                          className="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
                          style={{
                            width: `${Math.min(
                              100,
                              Math.round(
                                ((nativeProgress.snapshotDone +
                                  nativeProgress.snapshotFailedCount) /
                                  nativeProgress.snapshotTotal) *
                                  100,
                              ),
                            )}%`,
                          }}
                        />
                      </div>
                    )}
                  </div>
                )}

                <h3 className="mt-5 text-sm font-semibold">02　补抓离线正文</h3>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  范围为当前站点缺少正文的有效收藏。连续补抓会在后台运行，重启浏览器后恢复，遇限流暂停。
                </p>
                {missingSnapshotCount > 0 && (
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={nativeBusy || detectingUser}
                    data-testid="backfill-all"
                    onClick={() => void handleBackfillSnapshots(true)}
                  >
                    连续补抓剩余正文
                  </Button>
                )}
                {failures.length > 0 && (
                  <details className="mt-3 text-xs">
                    <summary>失效或无权限 · {failures.length} 篇，可单独重试</summary>
                    {failures.map((b) => (
                      <div key={b.id} className="mt-2 flex items-center justify-between gap-2">
                        <span className="truncate">
                          {b.title} #{b.postNumber}
                        </span>
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={nativeBusy || detectingUser}
                          onClick={() => void handleBackfillSnapshots(false, b.id)}
                        >
                          重试
                        </Button>
                      </div>
                    ))}
                  </details>
                )}
                {/* 缺失完整离线快照分批安全补抓提示条 */}
                {missingSnapshotCount > 0 && (
                  <div
                    data-testid="backfill-snapshots-card"
                    className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0 flex-1 text-[var(--text-secondary)]">
                      当前有{' '}
                      <strong className="text-[var(--text-primary)]">{missingSnapshotCount}</strong>{' '}
                      篇有效收藏仅有摘要，尚未抓取完整正文快照（404/无权限帖子已自动跳过）。
                    </div>
                    <Button
                      data-testid="backfill-snapshots-btn"
                      variant="outline"
                      size="xs"
                      disabled={backfilling || importing || Boolean(nativeProgress?.running)}
                      onClick={() => void handleBackfillSnapshots()}
                    >
                      <RefreshCw className={cn('h-3 w-3', backfilling && 'animate-spin')} />
                      {backfilling
                        ? '正在慢速补抓…'
                        : `慢速补抓下一批（最多 ${settings.nativeSync.maxSnapshotsPerRun} 篇）`}
                    </Button>
                  </div>
                )}
                <h3 className="mt-5 text-sm font-semibold">03　按批整理 AI 建议</h3>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  只提交原生导入中未整理或失败的记录，由你审核分类。预计 {candidates.length}{' '}
                  项任务，重试可能额外计费。
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                  <select
                    aria-label="AI 整理范围"
                    className="bg-[var(--bg-canvas)] p-2"
                    value={scope}
                    onChange={(e) => setScope(e.target.value)}
                  >
                    <option value="snapshots">仅有完整正文</option>
                    <option value="all">包含仅有摘要的书签</option>
                  </select>
                  <select
                    aria-label="AI 每批数量"
                    className="bg-[var(--bg-canvas)] p-2"
                    value={batchSize}
                    onChange={(e) => setBatchSize(Number(e.target.value))}
                  >
                    {[10, 25, 50, 100].map((n) => (
                      <option key={n} value={n}>
                        每批 {n} 篇
                      </option>
                    ))}
                  </select>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={aiSubmitting || nativeBusy || !candidates.length || pendingScan}
                    onClick={() => void queueMigration()}
                  >
                    提交 {candidates.length} 篇审核
                  </Button>
                </div>
              </div>

              {/* 2. 手机端单向「顺风车自动增量同步」配置 */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                      手机端单向「顺风车自动同步」
                    </h2>
                    <p className="mt-1 text-xs text-[var(--text-muted)]">
                      访问论坛且冷却到期时检查新增，每次最多 3 页，未完时保留断点。每隔 7
                      天借同步机会分批核对历史书签。
                    </p>
                  </div>
                </div>

                <div className="mt-3 space-y-2 text-xs">
                  {' '}
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      data-testid="native-fetch-snapshots-toggle"
                      type="checkbox"
                      checked={settings.nativeSync.fetchFullSnapshots}
                      onChange={(e) =>
                        void handlePatchNativeSync({ fetchFullSnapshots: e.target.checked })
                      }
                    />
                    <span>
                      日常增量同步时慢速补抓完整离线正文快照（单次安全上限{' '}
                      <strong>{settings.nativeSync.maxSnapshotsPerRun}</strong> 篇，404/403
                      自动标记失效不丢记录）
                    </span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      data-testid="native-trigger-ai-toggle"
                      type="checkbox"
                      checked={settings.nativeSync.triggerAiOnSync}
                      onChange={(e) =>
                        void handlePatchNativeSync({ triggerAiOnSync: e.target.checked })
                      }
                    />
                    <span>
                      仅日常增量新增书签自动排队（每次最多 {settings.nativeSync.maxSnapshotsPerRun}{' '}
                      篇）进入 AI 审核台（遵循前置规则与隐私板块脱敏，绝不自动乱建新分类）
                    </span>
                  </label>
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <label className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)] cursor-pointer">
                    <input
                      data-testid="native-autosync-toggle"
                      type="checkbox"
                      checked={settings.nativeSync.autoSyncEnabled}
                      onChange={(e) =>
                        void handlePatchNativeSync({ autoSyncEnabled: e.target.checked })
                      }
                    />
                    <span>开启访问 Linux.do 时自动静默增量同步</span>
                  </label>

                  <div className="flex items-center gap-2">
                    <span className="text-[var(--text-muted)]">冷却周期</span>
                    <select
                      data-testid="native-sync-cooldown-select"
                      aria-label="顺风车自动同步冷却周期"
                      value={settings.nativeSync.cooldownHours}
                      disabled={!settings.nativeSync.autoSyncEnabled}
                      onChange={(e) =>
                        void handlePatchNativeSync({ cooldownHours: Number(e.target.value) })
                      }
                      className="h-7 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-primary)] disabled:opacity-50"
                    >
                      <option value={24}>每 24 小时一次（推荐低频）</option>
                      <option value={12}>每 12 小时一次</option>
                      <option value={6}>每 6 小时一次</option>
                    </select>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3 text-[11px] text-[var(--text-muted)]">
                  <span>
                    {settings.nativeSync.lastSyncedAt
                      ? `最近同步：${new Date(settings.nativeSync.lastSyncedAt).toLocaleString('zh-CN')}${settings.nativeSync.lastSyncSummary ? ` · ${settings.nativeSync.lastSyncSummary}` : ''}`
                      : '尚未执行过原生书签同步'}
                  </span>

                  {ignoredCount > 0 && (
                    <button
                      type="button"
                      data-testid="reset-ignored-native-btn"
                      onClick={async () => {
                        await vaultDb.nativeIgnored.clear();
                        await handlePatchNativeSync({ ignoredBookmarkIds: [] });
                        flash('已重置忽略名单，可重新扫描全部书签以导入此前永久删除的记录');
                      }}
                      className="text-[var(--accent-text)] hover:underline cursor-pointer"
                    >
                      已忽略 {ignoredCount} 条已删书签 · 重置
                    </button>
                  )}
                </div>
              </div>

              {/* 3. 低频失效帖子巡检 */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  低频失效帖子巡检
                </h2>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  每次最多低频巡检最近 20 条收藏，自动标记 404 已删与 403
                  无权限状态，保护离线快照价值。
                </p>
                <Button
                  variant="outline"
                  className="mt-4"
                  disabled={checkingAlive || bookmarks.length === 0}
                  onClick={() => void handleCheckAlive()}
                >
                  <Activity className="h-3.5 w-3.5" />
                  {checkingAlive ? '低频巡检中…' : '巡检最近 20 条存活状态'}
                </Button>
              </div>
            </section>
          )}

          {/* Tab 5: 多端同步、开放导出与空间仪表盘 */}
          {activeTab === 'sync' && (
            <section className="space-y-5">
              <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <HardDrive className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                    <h2 className="text-sm font-semibold">本地冷热存储占用统计</h2>
                  </div>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={async () => {
                      const cleared = await clearAllSnapshots();
                      flash(`已清理 ${cleared} 份离线快照（收藏条目与摘要均完好保留）`);
                    }}
                  >
                    清空离线快照释放空间
                  </Button>
                </div>

                <div className="mt-4 grid grid-cols-3 gap-3 text-xs">
                  <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/70">
                    <div className="text-slate-500">热表元数据</div>
                    <div className="mt-1 text-base font-bold">
                      {formatBytes(stats.estimatedHotBytes)}
                    </div>
                    <div className="text-[11px] text-slate-400">{stats.bookmarkCount} 条收藏</div>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/70">
                    <div className="text-slate-500">冷表 gzip 快照</div>
                    <div className="mt-1 text-base font-bold text-teal-700 dark:text-teal-400">
                      {formatBytes(stats.snapshotCompressedBytes)}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {stats.snapshotCount} 份 · 原文约 {stats.snapshotRawChars.toLocaleString()} 字
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/70">
                    <div className="text-slate-500">平均单篇压缩大小</div>
                    <div className="mt-1 text-base font-bold">
                      {stats.snapshotCount > 0
                        ? formatBytes(
                            Math.round(stats.snapshotCompressedBytes / stats.snapshotCount),
                          )
                        : '0 B'}
                    </div>
                    <div className="text-[11px] text-slate-400">按需解压，零列表卡顿</div>
                  </div>
                </div>

                {/* 回收站自动清除设置与一键清空 */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4 text-xs dark:border-slate-800">
                  <div className="flex flex-wrap items-center gap-2">
                    <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                    <span className="font-medium">回收站自动清除周期</span>
                    <select
                      aria-label="设置回收站自动清除天数"
                      data-testid="settings-trash-retention"
                      value={settings.trashRetentionDays}
                      onChange={async (e) => {
                        const days = Number(e.target.value);
                        const saved = await patchSettings({ trashRetentionDays: days });
                        setSettings(saved);
                        onSettingsSaved?.(saved);
                        const purged = await purgeExpiredTrash(days);
                        flash(
                          days <= 0
                            ? '已关闭回收站自动清除（仅手动清空）'
                            : purged.deletedCount > 0
                              ? `已设为 ${days} 天自动清除，并清理了 ${purged.deletedCount} 篇超期回收站收藏`
                              : `已设为 ${days} 天后自动清除回收站`,
                        );
                      }}
                      className="h-7 rounded-lg border border-slate-200 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      {TRASH_RETENTION_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <Badge tone={stats.trashCount > 0 ? 'rose' : 'neutral'}>
                      当前回收站 {stats.trashCount} 篇
                    </Badge>
                  </div>

                  {stats.trashCount > 0 && (
                    <Button
                      data-testid="settings-empty-trash-btn"
                      variant="danger"
                      size="xs"
                      onClick={async () => {
                        const res = await emptyTrash();
                        if (res.deletedNativeIds && res.deletedNativeIds.length > 0) {
                          await appendIgnoredNativeBookmarkIds(res.deletedNativeIds);
                        }
                        flash(
                          `已一键清空回收站：永久删除 ${res.deletedCount} 篇收藏，释放快照 ${formatBytes(res.freedSnapshotBytes)}`,
                        );
                      }}
                    >
                      <Trash2 className="h-3 w-3" />
                      一键清空回收站 ({stats.trashCount})
                    </Button>
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <h2 className="text-sm font-semibold">
                  无服务器多端云同步（WebDAV / GitHub Gist）
                </h2>
                <div className="mt-4 space-y-3 text-xs">
                  <select
                    value={settings.sync.provider}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        sync: {
                          ...settings.sync,
                          provider: e.target.value as typeof settings.sync.provider,
                        },
                      })
                    }
                    className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="none">不启用云同步（纯本地）</option>
                    <option value="webdav">WebDAV（坚果云 / Alist / NAS）</option>
                    <option value="gist">GitHub 私有 Gist</option>
                  </select>

                  {settings.sync.provider === 'webdav' && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Input
                        value={settings.sync.webdavUrl}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            sync: { ...settings.sync, webdavUrl: e.target.value },
                          })
                        }
                        placeholder="WebDAV 地址，如 https://dav.jianguoyun.com/dav"
                      />
                      <Input
                        value={settings.sync.webdavPath}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            sync: { ...settings.sync, webdavPath: e.target.value },
                          })
                        }
                        placeholder="/dokeep/backup.json"
                      />
                      <Input
                        value={settings.sync.webdavUsername}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            sync: { ...settings.sync, webdavUsername: e.target.value },
                          })
                        }
                        placeholder="用户名"
                      />
                      <Input
                        type="password"
                        value={settings.sync.webdavPassword}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            sync: { ...settings.sync, webdavPassword: e.target.value },
                          })
                        }
                        placeholder="应用专用密码"
                      />
                    </div>
                  )}

                  {settings.sync.provider === 'gist' && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Input
                        type="password"
                        value={settings.sync.gistToken}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            sync: { ...settings.sync, gistToken: e.target.value },
                          })
                        }
                        placeholder="GitHub PAT（仅需 gist 权限）"
                      />
                      <Input
                        value={settings.sync.gistId}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            sync: { ...settings.sync, gistId: e.target.value },
                          })
                        }
                        placeholder="Gist ID（首次留空自动创建私有 Gist）"
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    <Button variant="primary" onClick={() => void handleSaveSettings()}>
                      保存同步配置
                    </Button>
                    {settings.sync.provider !== 'none' && (
                      <>
                        <Button
                          variant="outline"
                          disabled={syncing}
                          onClick={() => void handleRunSync('merge')}
                        >
                          双向合并同步
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={syncing}
                          onClick={() => void handleRunSync('push')}
                        >
                          仅推送
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={syncing}
                          onClick={() => void handleRunSync('pull')}
                        >
                          仅拉取
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <h2 className="text-sm font-semibold">开放数据导入与导出（强制脱敏密钥）</h2>
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <Button
                    data-testid="export-json-btn"
                    variant="outline"
                    onClick={() => void handleExportJson(false)}
                  >
                    <Download className="h-3.5 w-3.5" />
                    导出 JSON（轻量元数据）
                  </Button>
                  <Button variant="outline" onClick={() => void handleExportJson(true)}>
                    <Download className="h-3.5 w-3.5" />
                    导出 JSON（含压缩快照）
                  </Button>
                  <Button variant="outline" onClick={handleExportCsv}>
                    <Download className="h-3.5 w-3.5" />
                    导出 CSV (Excel)
                  </Button>
                  <Button variant="outline" onClick={() => void handleExportObsidian()}>
                    <Download className="h-3.5 w-3.5" />
                    导出 Obsidian Markdown
                  </Button>

                  <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 text-xs font-medium text-slate-800 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-100">
                    <Upload className="h-3.5 w-3.5" />
                    <span>导入 JSON 备份</span>
                    <input
                      type="file"
                      accept="application/json"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void handleImportJsonFile(file);
                      }}
                    />
                  </label>
                </div>
              </div>
            </section>
          )}

          {/* Tab 8: 使用帮助 */}
          {activeTab === 'help' && (
            <section className="space-y-4">
              <HelpCenterPanel
                appVersion={appVersion}
                onJumpTab={(target) => setActiveTab(target)}
              />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
