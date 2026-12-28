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
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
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
import { patchSettings, saveSettings } from '@/core/settings/store';
import {
  buildSanitizedBackupPayload,
  exportBookmarksToCsv,
  exportBookmarksToObsidianMarkdown,
  mergeBackupPayload,
  type VaultBackupPayload,
} from '@/core/sync/exporter';
import type { AiTagMode, AppSettings, BookmarkRecord, FolderIconKey, LocalRule } from '@/types';
import { AiReviewTable } from '@/ui/components/AiReviewTable';
import { FolderManagerPanel } from '@/ui/components/FolderManagerPanel';
import { HelpCenterPanel } from '@/ui/components/HelpCenterPanel';
import { TagManagerPanel } from '@/ui/components/TagManagerPanel';
import { Badge, Button, Input } from '@/ui/components/ui/primitives';
import { VaultLogo } from '@/ui/components/VaultLogo';
import {
  useAppSettings,
  useVaultBookmarks,
  useVaultFolders,
  useVaultStats,
  useVaultTrash,
} from '@/ui/hooks/useVaultData';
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

export function SettingsCenter({
  mode,
  initialTab = 'review',
  onClose,
  onSettingsSaved,
}: SettingsCenterProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabKey>(initialTab);
  const { settings, setSettings } = useAppSettings();
  const bookmarks = useVaultBookmarks();
  const trashBookmarks = useVaultTrash();
  const folders = useVaultFolders();
  const stats = useVaultStats();

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const [notice, setNotice] = useState<string | null>(null);
  const [testingLlm, setTestingLlm] = useState(false);

  const [importOrigin, setImportOrigin] = useState('https://linux.do');
  const [importUsername, setImportUsername] = useState('');
  const [importWithAi, setImportWithAi] = useState(true);
  const [importing, setImporting] = useState(false);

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
    const saved = await saveSettings(settings);
    setSettings(saved);
    onSettingsSaved?.(saved);
    flash('配置已安全保存到本地扩展存储');
  };

  const handleTestLlm = async () => {
    setTestingLlm(true);
    try {
      const res = await sendMessage('testLlmConnection', {
        baseUrl: settings.llm.baseUrl,
        apiKey: settings.llm.apiKey,
        model: settings.llm.model,
        timeoutMs: settings.llm.timeoutMs,
      });
      if (res.ok) {
        flash(`模型连通成功（延迟 ${res.latencyMs ?? 0} ms）`);
      } else {
        flash(`模型连通失败：${res.error}`);
      }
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

  const handleImportNative = async () => {
    if (!importUsername.trim()) {
      flash('请输入你在 Linux.do 的用户名');
      return;
    }
    setImporting(true);
    try {
      const res = await sendMessage('importNativeBookmarks', {
        baseOrigin: importOrigin.trim(),
        username: importUsername.trim(),
        triggerAi: importWithAi,
      });
      if (res.errors.length > 0) {
        flash(`导入部分失败：${res.errors.join('；')}`);
      } else {
        flash(
          `导入完成：新增 ${res.imported} 条，跳过重复 ${res.skipped} 条，已入 AI 审核队列 ${res.queuedForAi} 条`,
        );
      }
    } finally {
      setImporting(false);
    }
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
      return manifest?.version ?? '1.0.0';
    } catch {
      return '1.0.0';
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
                    <span className="font-medium">单帖正文最大输入字数（控成本）</span>
                    <Input
                      type="number"
                      min={500}
                      max={8000}
                      value={settings.llm.maxInputChars}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          llm: { ...settings.llm, maxInputChars: Number(e.target.value) || 2200 },
                        })
                      }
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

                  <label className="space-y-1 text-xs sm:col-span-2">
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
                      <option value="open">
                        优先复用已有标签，允许适度补充新标签（推荐，自动大小写归一化）
                      </option>
                      <option value="strict">
                        严格仅从已有标签库中选择（防止标签膨胀；库为空时自动回退）
                      </option>
                    </select>
                  </label>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-4 text-xs">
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

          {/* Tab 4: 原生书签导入 & 低频存活巡检 */}
          {activeTab === 'import' && (
            <section className="space-y-5">
              <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <h2 className="text-sm font-semibold">导入 Linux.do 原生书签（串行限速防 429）</h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  复用浏览器当前登录态，按 900ms 串行节流拉取 `/u/用户名/bookmarks.json`，遇 429
                  自动指数退避。
                </p>

                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Input
                    value={importOrigin}
                    onChange={(e) => setImportOrigin(e.target.value)}
                    placeholder="https://linux.do"
                  />
                  <Input
                    data-testid="import-username"
                    value={importUsername}
                    onChange={(e) => setImportUsername(e.target.value)}
                    placeholder="你的 Linux.do 用户名"
                  />
                </div>

                <label className="mt-3 inline-flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={importWithAi}
                    onChange={(e) => setImportWithAi(e.target.checked)}
                  />
                  导入后自动排队进入 AI 批量审核台
                </label>

                <div className="mt-4">
                  <Button
                    variant="primary"
                    disabled={importing}
                    onClick={() => void handleImportNative()}
                  >
                    {importing ? '限速导入中…' : '开始导入原生书签'}
                  </Button>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <h2 className="text-sm font-semibold">低频失效帖子巡检</h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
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
