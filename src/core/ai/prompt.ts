import { truncateForLlm } from '@/core/discourse/markdown';
import type { AiTagMode, BookmarkRecord, FolderRecord } from '@/types';

export interface ClassifyPromptMessages {
  system: string;
  user: string;
  estimatedTokens: number;
}

/** 粗略估算中英混合文本 Token 数量（用于前端预估成本） */
export function estimateTokens(text: string): number {
  let cjkCount = 0;
  let otherCount = 0;
  for (const ch of text) {
    if (/[\u4e00-\u9fff]/.test(ch)) {
      cjkCount++;
    } else {
      otherCount++;
    }
  }
  return Math.ceil(cjkCount * 0.7 + otherCount * 0.3);
}

const JSON_SCHEMA_LINE =
  '{"folder":"分类名","isNewFolderSuggestion":false,"tags":["标签"],"summary":"<=80字核心摘要","contentType":"guide|tool|deal|api|discussion|resource|other","timeliness":"evergreen|time-sensitive","extractedLinks":[{"label":"名","url":"https://..."}],"confidence":0.9}';

/** 构建精简高密度的约束式分类 Prompt（同帖已有归类时走超轻模板，降低首字延迟与 Token 开销） */
export function buildClassifyPrompt(params: {
  bookmark: Pick<
    BookmarkRecord,
    'title' | 'author' | 'discourseCategory' | 'discourseTags' | 'postNumber' | 'url'
  >;
  markdownBody: string | null;
  folders: FolderRecord[];
  existingTags: string[];
  maxInputChars: number;
  allowBody: boolean;
  aiTagMode?: AiTagMode;
  inheritedFolderName?: string;
}): ClassifyPromptMessages {
  // 单独构造白名单请求，避免常规模板中的作者、位置、目录及个人标签进入隐私请求。
  if (!params.allowBody) {
    const { title, discourseTags } = params.bookmark;
    const system = [
      '只根据标题和原标签分类，给出简短摘要，不猜测正文或链接，extractedLinks 返回 []。仅输出 JSON。',
      JSON_SCHEMA_LINE,
    ].join('\n');
    const user = [
      `标题：${title}`,
      ...(discourseTags.length ? [`原标签：${discourseTags.join(', ')}`] : []),
    ].join('\n');
    return { system, user, estimatedTokens: estimateTokens(system + user) + 160 };
  }

  const isStrictTagMode = params.aiTagMode === 'strict' && params.existingTags.length > 0;
  const topTagsText = params.existingTags.slice(0, isStrictTagMode ? 60 : 30).join('、') || '暂无';

  const tagHeader = isStrictTagMode
    ? `已有标签（严格模式：严禁自造新标签，仅从中选 1~4 个，无匹配返回 []）：${topTagsText}`
    : `已有高频标签（优先复用且大小写一致，返回 2~4 个精准技术标签，忌“分享/帖子”）：${topTagsText}`;

  let system: string;
  if (params.inheritedFolderName) {
    // 同帖已有归类：分类已锁定，省去全套目录树说明，显著缩短输入 Token 与首字延迟
    system = [
      'Linux.do 收藏整理助手。仅输出严格合法 JSON，不要 Markdown 或解释。',
      `同帖已归属分类：${params.inheritedFolderName}（folder 必须填「${params.inheritedFolderName}」，isNewFolderSuggestion=false）。`,
      tagHeader,
      '重点提炼本楼核心摘要（简体中文 <=80 字）与有价值外链（最多 5 条，无则 []）；限时活动标 time-sensitive，其余 evergreen。',
      `输出结构：${JSON_SCHEMA_LINE}`,
    ].join('\n');
  } else {
    const folderListText = params.folders
      .filter((f) => f.id !== 'inbox')
      .map((f) => `- ${f.name}${f.description ? `：${f.description}` : ''}`)
      .join('\n');

    system = [
      'Linux.do 收藏分类专家。仅输出严格合法 JSON，不要 Markdown 或解释。',
      '现有分类（优先完全一致匹配，仅全不合适时才建议新分类并设 isNewFolderSuggestion=true）：',
      folderListText || '- 教程攻略\n- 开源工具\n- AI 与模型\n- 羊毛福利\n- 资料资源',
      tagHeader,
      '要求：summary 用 1 句简体中文概括核心价值（<=80 字）；限时优惠/邀请码标 time-sensitive，其余 evergreen；extractedLinks 仅提正文高价值链接（最多 5 条，无则 []）。',
      `输出结构：${JSON_SCHEMA_LINE}`,
    ].join('\n');
  }

  const effectiveLimit = params.inheritedFolderName
    ? Math.min(params.maxInputChars, 1000)
    : params.maxInputChars;

  const bodySection = params.markdownBody?.trim()
    ? truncateForLlm(params.markdownBody, effectiveLimit)
    : '（暂无正文快照）';

  const user = [
    `标题：${params.bookmark.title}`,
    `板块：${params.bookmark.discourseCategory || '未知'} | 作者：${params.bookmark.author || '未知'} | 位置：${params.bookmark.postNumber > 1 ? `#${params.bookmark.postNumber}楼` : '主楼'}`,
    ...(params.bookmark.discourseTags.length > 0
      ? [`原标签：${params.bookmark.discourseTags.join(', ')}`]
      : []),
    ...(params.inheritedFolderName ? [`同帖已归属分类：${params.inheritedFolderName}`] : []),
    '',
    bodySection,
  ].join('\n');

  return {
    system,
    user,
    estimatedTokens: estimateTokens(system + user) + 160,
  };
}
