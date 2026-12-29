import { truncateForLlm } from '@/core/discourse/markdown';
import type { AiTagMode, BookmarkRecord, FolderRecord } from '@/types';

const JSON_SCHEMA_LINE =
  '{"folder":"现有分类名","isNewFolderSuggestion":false,"tags":["标签1","标签2"],"summary":"一句话核心摘要","contentType":"guide|tool|deal|api|discussion|resource|other","timeliness":"evergreen|time-sensitive","extractedLinks":[{"label":"名称","url":"https://..."}],"confidence":0.9}';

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

/** 构建带现有目录树与标签上下文的约束式分类 Prompt */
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

  const folderListText = params.folders
    .filter((f) => f.id !== 'inbox')
    .map((f) => `- ${f.name}${f.description ? `（${f.description}）` : ''}`)
    .join('\n');

  const isStrictTagMode = params.aiTagMode === 'strict' && params.existingTags.length > 0;
  const topTagsText = params.existingTags.slice(0, isStrictTagMode ? 80 : 40).join('、') || '暂无';

  const tagHeader = isStrictTagMode
    ? `【用户已有标签库（严格模式：必须仅从中选择，严禁自造新标签）】${topTagsText}`
    : `【用户已有高频标签（优先复用并保持大小写一致）】${topTagsText}`;

  const tagRule = isStrictTagMode
    ? '3. tags 必须严格从【用户已有标签库】中挑选 1~4 个最匹配的标签，不得创造新标签；若无匹配项则返回 []。'
    : '3. tags 返回 2~4 个精准中文或英文技术标签，优先复用已有高频标签（保持完全一致的大小写），避免宽泛废词（如“分享”“帖子”）。';

  const system = [
    '你是 Linux.do 论坛帖子知识库分类专家。请将用户收藏的帖子归类，并输出严格合法的 JSON 对象（不要输出任何 Markdown 解释文字）。',
    '',
    '【用户现有分类目录（必须优先从中选择完全一致的名称）】',
    folderListText || '- 教程攻略\n- 开源工具\n- AI 与模型\n- 羊毛福利\n- 资料资源',
    '',
    tagHeader,
    '',
    '【分类约束规则】',
    '1. 90% 情况下请直接归入现有分类，仅当所有现有分类都明显不合适时才建议新分类，并将 isNewFolderSuggestion 设为 true。',
    '2. summary 用 1 句精炼简体中文概括帖子核心价值（<= 100字），消除标题党歧义。',
    tagRule,
    '4. timeliness：限时羊毛、邀请码、优惠活动标记为 "time-sensitive"，长期有效教程/工具标记为 "evergreen"。',
    '5. extractedLinks：仅提取正文里真正有价值的外部链接（GitHub、官网、文档），最多 5 条；没有则返回 []。',
    '6. 必须只输出如下 JSON 结构：',
    JSON_SCHEMA_LINE,
  ].join('\n');

  const bodySection = params.markdownBody?.trim()
    ? truncateForLlm(params.markdownBody, params.maxInputChars)
    : '（暂无正文快照）';

  const user = [
    `标题：${params.bookmark.title}`,
    `板块：${params.bookmark.discourseCategory || '未知'}`,
    `论坛原标签：${params.bookmark.discourseTags.join(', ') || '无'}`,
    `作者：${params.bookmark.author || '未知'}`,
    `收藏位置：${params.bookmark.postNumber > 1 ? `第 ${params.bookmark.postNumber} 楼回复` : '主楼'}`,
    '',
    '正文内容：',
    bodySection,
  ].join('\n');

  return {
    system,
    user,
    estimatedTokens: estimateTokens(system + user) + 180,
  };
}
