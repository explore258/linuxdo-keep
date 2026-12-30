import { ensureDefaultFolders, type VaultDatabase, vaultDb } from '@/core/db';
import { diffTagMeta, stampBookmarkFieldsFromRecord } from '@/core/db/merge-meta';
import {
  getAllTagStats,
  getSnapshotMarkdown,
  resolveTopicExistingFolderId,
  withAiSuggestion,
} from '@/core/db/repository';
import { extractLinksFromMarkdown } from '@/core/discourse/markdown';
import { computeTagStats, normalizeTags } from '@/core/tags/normalize';
import type {
  AiSuggestion,
  AppSettings,
  BookmarkFieldGroup,
  BookmarkRecord,
  FolderRecord,
} from '@/types';
import { callChatCompletions, isLlmConfigured } from './client';
import { parseAiClassifyResponse } from './parser';
import { resolvePrivacyDecision } from './privacy';
import { buildClassifyPrompt } from './prompt';
import { evaluateLocalRules } from './rules';

/** 批量调度时可复用的只读上下文缓存，避免逐条全表扫描 IndexedDB */
export interface SharedClassifyContext {
  folders: FolderRecord[];
  existingTags: string[];
}

export interface ClassifyBookmarkResult {
  status: 'done' | 'review' | 'skipped' | 'failed';
  bookmark?: BookmarkRecord;
  error?: string;
  latencyMs?: number;
}

/** 单条收藏 AI 分类编排器：前置规则 → 隐私策略 → 约束 Prompt → Zod 校验 → 自动归类或进审核台 */
export async function classifySingleBookmark(params: {
  bookmarkId: string;
  mode: 'auto' | 'review';
  settings: AppSettings;
  db?: VaultDatabase;
  fetchImpl?: typeof fetch;
  sharedContext?: SharedClassifyContext;
}): Promise<ClassifyBookmarkResult> {
  const db = params.db ?? vaultDb;
  await ensureDefaultFolders(db);

  const bookmark = await db.bookmarks.get(params.bookmarkId);
  if (!bookmark) {
    return { status: 'failed', error: '收藏记录不存在' };
  }
  if (bookmark.deletedAt) {
    return { status: 'skipped', bookmark };
  }

  // 仅在短事务内重新读取并写回，模型请求不占用事务。已取消的任务不能重建收藏。
  const writeCurrent = (
    expected: BookmarkRecord['aiStatus'],
    change: (current: BookmarkRecord) => BookmarkRecord,
  ) =>
    db.transaction('rw', db.bookmarks, async () => {
      const current = await db.bookmarks.get(bookmark.id);
      if (
        !current ||
        current.deletedAt ||
        current.createdAt !== bookmark.createdAt ||
        current.aiStatus !== expected
      )
        return undefined;
      const updated = change(current);
      await db.bookmarks.put(updated);
      return updated;
    });

  // 1. 本地前置规则匹配（零 Token 消耗）
  const ruleMatch = evaluateLocalRules(
    {
      title: bookmark.title,
      discourseCategory: bookmark.discourseCategory,
      discourseTags: bookmark.discourseTags,
    },
    params.settings.rules,
  );

  if (ruleMatch?.skipAi) {
    const existingTags =
      ruleMatch.addTags.length > 0 ? (await getAllTagStats(db)).map((s) => s.tag) : undefined;
    const updated = await writeCurrent(bookmark.aiStatus, (current) => {
      const now = Date.now();
      const nextFolderId =
        current.folderId === bookmark.folderId ? ruleMatch.folderId : current.folderId;
      const nextTags = normalizeTags([...current.tags, ...ruleMatch.addTags], existingTags, 8);
      const fields: BookmarkFieldGroup[] = ['ai'];
      if (nextFolderId !== current.folderId) fields.push('folderId');
      const tagsChanged =
        nextTags.length !== current.tags.length ||
        nextTags.some((tag, idx) => tag !== current.tags[idx]);
      if (tagsChanged) fields.push('tags');
      return {
        ...current,
        folderId: nextFolderId,
        tags: nextTags,
        tagMeta: tagsChanged
          ? diffTagMeta(current.tags, nextTags, current.tagMeta, now, current.updatedAt)
          : current.tagMeta,
        aiStatus: 'done',
        aiError: undefined,
        updatedAt: now,
        ...stampBookmarkFieldsFromRecord(current, fields, now),
      };
    });
    return updated ? { status: 'done', bookmark: updated } : { status: 'skipped' };
  }

  // 2. 隐私板块防线判定（站内私信类书签同样强制套用隐私防线）
  const privacy = resolvePrivacyDecision(
    bookmark.discourseCategory,
    params.settings,
    Boolean(bookmark.isPrivateMessage),
  );
  if (privacy.action === 'skip') {
    const updated = await writeCurrent(bookmark.aiStatus, (current) => {
      const now = Date.now();
      return {
        ...current,
        aiStatus: 'skipped',
        aiError: undefined,
        updatedAt: now,
        ...stampBookmarkFieldsFromRecord(current, ['ai'], now),
      };
    });
    return { status: 'skipped', bookmark: updated };
  }

  if (!isLlmConfigured(privacy.effectiveLlm)) {
    const err = '尚未配置大模型 API Key（或本地模型地址与名称）';
    const failed = await writeCurrent(bookmark.aiStatus, (current) => {
      const now = Date.now();
      return {
        ...current,
        aiStatus: 'failed',
        aiError: err,
        updatedAt: now,
        ...stampBookmarkFieldsFromRecord(current, ['ai'], now),
      };
    });
    return failed ? { status: 'failed', error: err } : { status: 'skipped' };
  }

  const processing = await writeCurrent(bookmark.aiStatus, (current) => {
    const now = Date.now();
    return {
      ...current,
      aiStatus: 'processing',
      aiError: undefined,
      updatedAt: now,
      ...stampBookmarkFieldsFromRecord(current, ['ai'], now),
    };
  });
  if (!processing) return { status: 'skipped' };

  try {
    // 3. 收集上下文：批量场景优先复用 sharedContext 避免重复全表扫描，按需解压冷表快照
    const [folders, existingTags, snapshotMd, inheritedFolderId] = await Promise.all([
      params.sharedContext
        ? Promise.resolve(params.sharedContext.folders)
        : db.folders.orderBy('order').toArray(),
      params.sharedContext
        ? Promise.resolve(params.sharedContext.existingTags)
        : db.bookmarks
            .toArray()
            .then((all) => computeTagStats(all.filter((b) => !b.deletedAt)).map((s) => s.tag)),
      privacy.allowBody ? getSnapshotMarkdown(bookmark.id, db) : Promise.resolve(null),
      ruleMatch?.folderId
        ? Promise.resolve<string | null>(null)
        : resolveTopicExistingFolderId(bookmark.topicId, bookmark.id, db),
    ]);

    const inheritedFolder = inheritedFolderId
      ? folders.find((f) => f.id === inheritedFolderId)
      : undefined;

    const aiTagMode = params.settings.llm.aiTagMode ?? 'open';

    const prompt = buildClassifyPrompt({
      bookmark,
      markdownBody: snapshotMd,
      folders,
      existingTags,
      maxInputChars: privacy.effectiveLlm.maxInputChars,
      allowBody: privacy.allowBody,
      aiTagMode,
      inheritedFolderName: inheritedFolder?.name,
    });

    // 4. 调用大模型并经过 Zod 强校验（非思考模式锁定小输出预算 + JSON Mode 加速响应）
    const completion = await callChatCompletions({
      config: privacy.effectiveLlm,
      system: prompt.system,
      user: prompt.user,
      maxTokens: privacy.effectiveLlm.disableThinking === false ? undefined : 380,
      jsonMode: true,
      fetchImpl: params.fetchImpl,
    });

    const parsed = parseAiClassifyResponse(completion.content);
    const fallbackLinks =
      parsed.extractedLinks.length > 0 || !snapshotMd
        ? parsed.extractedLinks
        : extractLinksFromMarkdown(snapshotMd, 5);

    const matchedFolder =
      inheritedFolder ??
      folders.find((f) => f.name.trim().toLowerCase() === parsed.folder.trim().toLowerCase());

    const existingTagLowerSet = new Set(existingTags.map((t) => t.toLowerCase()));
    const filteredAiTags =
      aiTagMode === 'strict' && existingTags.length > 0
        ? parsed.tags.filter((t) => existingTagLowerSet.has(t.trim().toLowerCase()))
        : parsed.tags;

    const mergedTags = normalizeTags(
      [...(ruleMatch?.addTags ?? []), ...filteredAiTags],
      existingTags,
      6,
    );

    const suggestion: AiSuggestion = {
      folderName: inheritedFolder ? inheritedFolder.name : parsed.folder,
      isNewFolder: inheritedFolder ? false : parsed.isNewFolderSuggestion || !matchedFolder,
      tags: mergedTags,
      summary: parsed.summary,
      contentType: parsed.contentType,
      timeliness: parsed.timeliness,
      extractedLinks: fallbackLinks,
      confidence: parsed.confidence,
      estimatedTokens: completion.totalTokens ?? prompt.estimatedTokens,
    };

    // 5. 审核模式 / 建议新分类 / 置信度不足 → 进入人工审核台，防止标签与分类失控
    // 注：若同帖已有归属目录且非显式审核模式，直接归入同一目录完成摘要与标签提炼，避免拆散同帖
    const needsReview =
      params.mode === 'review' ||
      (!inheritedFolder &&
        (suggestion.isNewFolder ||
          suggestion.confidence < params.settings.llm.confidenceThreshold));

    const updated = await writeCurrent('processing', (current) => {
      // 用户手动整理优先，冲突的自动分类转为待审核。
      const edited =
        current.folderId !== bookmark.folderId ||
        current.tags.length !== bookmark.tags.length ||
        current.tags.some((tag, index) => tag !== bookmark.tags[index]);
      const folderId = ruleMatch?.folderId ?? inheritedFolder?.id;
      if (needsReview || edited) {
        const now = Date.now();
        const nextFolderId = edited ? current.folderId : (folderId ?? current.folderId);
        const fields: BookmarkFieldGroup[] =
          nextFolderId !== current.folderId ? ['ai', 'folderId'] : ['ai'];
        return {
          ...current,
          folderId: nextFolderId,
          aiStatus: 'review',
          aiSuggestion: suggestion,
          aiError: undefined,
          updatedAt: now,
          ...stampBookmarkFieldsFromRecord(current, fields, now),
        };
      }
      return withAiSuggestion(
        current,
        suggestion,
        folderId ?? matchedFolder?.id ?? current.folderId,
        mergedTags,
      );
    });
    if (!updated) return { status: 'skipped' };
    return {
      status: updated.aiStatus === 'review' ? 'review' : 'done',
      bookmark: updated,
      latencyMs: completion.latencyMs,
    };
  } catch (err) {
    const message = (err as Error).message || 'AI 分类异常';
    const failed = await writeCurrent('processing', (current) => {
      const now = Date.now();
      return {
        ...current,
        aiStatus: 'failed',
        aiError: message,
        updatedAt: now,
        ...stampBookmarkFieldsFromRecord(current, ['ai'], now),
      };
    });
    return failed ? { status: 'failed', error: message } : { status: 'skipped' };
  }
}
