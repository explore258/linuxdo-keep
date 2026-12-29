import { ensureDefaultFolders, type VaultDatabase, vaultDb } from '@/core/db';
import {
  applyAiSuggestionToBookmark,
  getAllTagStats,
  getSnapshotMarkdown,
} from '@/core/db/repository';
import { extractLinksFromMarkdown } from '@/core/discourse/markdown';
import { computeTagStats, normalizeTags } from '@/core/tags/normalize';
import type { AiSuggestion, AppSettings, BookmarkRecord } from '@/types';
import { callChatCompletions, isLlmConfigured } from './client';
import { parseAiClassifyResponse } from './parser';
import { resolvePrivacyDecision } from './privacy';
import { buildClassifyPrompt } from './prompt';
import { evaluateLocalRules } from './rules';

export interface ClassifyBookmarkResult {
  status: 'done' | 'review' | 'skipped' | 'failed';
  bookmark?: BookmarkRecord;
  error?: string;
}

/** 单条收藏 AI 分类编排器：前置规则 → 隐私策略 → 约束 Prompt → Zod 校验 → 自动归类或进审核台 */
export async function classifySingleBookmark(params: {
  bookmarkId: string;
  mode: 'auto' | 'review';
  settings: AppSettings;
  db?: VaultDatabase;
  fetchImpl?: typeof fetch;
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
    const mergedTags = normalizeTags([...bookmark.tags, ...ruleMatch.addTags], existingTags, 8);
    const updated: BookmarkRecord = {
      ...bookmark,
      folderId: ruleMatch.folderId,
      tags: mergedTags,
      aiStatus: 'done',
      aiError: undefined,
      updatedAt: Date.now(),
    };
    await db.bookmarks.put(updated);
    return { status: 'done', bookmark: updated };
  }

  // 2. 隐私板块防线判定（站内私信类书签同样强制套用隐私防线）
  const privacy = resolvePrivacyDecision(
    bookmark.discourseCategory,
    params.settings,
    Boolean(bookmark.isPrivateMessage),
  );
  if (privacy.action === 'skip') {
    const updated: BookmarkRecord = {
      ...bookmark,
      aiStatus: 'skipped',
      aiError: undefined,
      updatedAt: Date.now(),
    };
    await db.bookmarks.put(updated);
    return { status: 'skipped', bookmark: updated };
  }

  // 未配置有效模型（远程端点缺少 API Key 或未填地址/模型）时直接标记待配置，避免静默向默认云端发无效请求
  if (!isLlmConfigured(privacy.effectiveLlm)) {
    const err = '尚未配置大模型 API Key（或本地模型地址与名称）';
    await db.bookmarks.update(bookmark.id, {
      aiStatus: 'failed',
      aiError: err,
      updatedAt: Date.now(),
    });
    return { status: 'failed', error: err };
  }

  await db.bookmarks.update(bookmark.id, {
    aiStatus: 'processing',
    aiError: undefined,
    updatedAt: Date.now(),
  });

  try {
    // 3. 收集上下文：仅允许读取正文时才解压冷表快照
    const [folders, allBookmarks, snapshotMd] = await Promise.all([
      db.folders.orderBy('order').toArray(),
      db.bookmarks.toArray(),
      privacy.allowBody ? getSnapshotMarkdown(bookmark.id, db) : Promise.resolve(null),
    ]);

    const existingTags = computeTagStats(allBookmarks.filter((b) => !b.deletedAt)).map(
      (s) => s.tag,
    );
    const aiTagMode = params.settings.llm.aiTagMode ?? 'open';

    const prompt = buildClassifyPrompt({
      bookmark,
      markdownBody: snapshotMd,
      folders,
      existingTags,
      maxInputChars: privacy.effectiveLlm.maxInputChars,
      allowBody: privacy.allowBody,
      aiTagMode,
    });

    // 4. 调用大模型并经过 Zod 强校验
    const completion = await callChatCompletions({
      config: privacy.effectiveLlm,
      system: prompt.system,
      user: prompt.user,
      fetchImpl: params.fetchImpl,
    });

    const parsed = parseAiClassifyResponse(completion.content);
    const fallbackLinks =
      parsed.extractedLinks.length > 0 || !snapshotMd
        ? parsed.extractedLinks
        : extractLinksFromMarkdown(snapshotMd, 5);

    const matchedFolder = folders.find(
      (f) => f.name.trim().toLowerCase() === parsed.folder.trim().toLowerCase(),
    );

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
      folderName: parsed.folder,
      isNewFolder: parsed.isNewFolderSuggestion || !matchedFolder,
      tags: mergedTags,
      summary: parsed.summary,
      contentType: parsed.contentType,
      timeliness: parsed.timeliness,
      extractedLinks: fallbackLinks,
      confidence: parsed.confidence,
      estimatedTokens: completion.totalTokens ?? prompt.estimatedTokens,
    };

    // 5. 审核模式 / 建议新分类 / 置信度不足 → 进入人工审核台，防止标签与分类失控
    const needsReview =
      params.mode === 'review' ||
      suggestion.isNewFolder ||
      suggestion.confidence < params.settings.llm.confidenceThreshold;

    if (needsReview) {
      const reviewRecord: BookmarkRecord = {
        ...bookmark,
        folderId: ruleMatch?.folderId ?? bookmark.folderId,
        aiStatus: 'review',
        aiSuggestion: suggestion,
        aiError: undefined,
        updatedAt: Date.now(),
      };
      await db.bookmarks.put(reviewRecord);
      return { status: 'review', bookmark: reviewRecord };
    }

    // 6. 高置信度命中现有目录 → 自动应用落库
    const applied = await applyAiSuggestionToBookmark(
      bookmark.id,
      suggestion,
      {
        allowCreateFolder: false,
        overrideFolderId: ruleMatch?.folderId ?? matchedFolder?.id,
        overrideTags: mergedTags,
      },
      db,
    );

    return { status: 'done', bookmark: applied ?? undefined };
  } catch (err) {
    const message = (err as Error).message || 'AI 分类异常';
    await db.bookmarks.update(bookmark.id, {
      aiStatus: 'failed',
      aiError: message,
      updatedAt: Date.now(),
    });
    return { status: 'failed', error: message };
  }
}
