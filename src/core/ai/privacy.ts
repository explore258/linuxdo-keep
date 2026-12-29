import type { AppSettings, LlmConfig } from '@/types';

export interface PrivacyDecision {
  isPrivateCategory: boolean;
  action: 'normal' | 'title-only' | 'local-only' | 'skip';
  effectiveLlm: LlmConfig;
  allowBody: boolean;
}

export function isPrivateDiscourseCategory(category: string, privateCategories: string[]): boolean {
  const normalized = category.trim().toLowerCase();
  if (!normalized) return false;
  return privateCategories.some((item) => {
    const target = item.trim().toLowerCase();
    return target.length > 0 && normalized.includes(target);
  });
}

/** 根据隐私板块配置（及私信标识）决定本次 AI 分类的路由与正文脱敏策略 */
export function resolvePrivacyDecision(
  discourseCategory: string,
  settings: AppSettings,
  forcePrivate = false,
): PrivacyDecision {
  const isPrivate =
    forcePrivate ||
    !discourseCategory.trim() || // 板块未知时不能排除私信或受限帖子
    isPrivateDiscourseCategory(discourseCategory, settings.privacy.privateCategories);

  if (!isPrivate) {
    return {
      isPrivateCategory: false,
      action: 'normal',
      effectiveLlm: settings.llm,
      allowBody: true,
    };
  }

  if (settings.privacy.strategy === 'skip') {
    return {
      isPrivateCategory: true,
      action: 'skip',
      effectiveLlm: settings.llm,
      allowBody: false,
    };
  }

  if (settings.privacy.strategy === 'local-only') {
    return {
      isPrivateCategory: true,
      action: 'local-only',
      effectiveLlm: {
        ...settings.llm,
        providerName: '本地 Ollama',
        baseUrl: settings.privacy.localBaseUrl,
        apiKey: '',
        model: settings.privacy.localModel,
      },
      allowBody: true,
    };
  }

  // 默认安全策略：title-only，绝不向云端发送正文快照
  return {
    isPrivateCategory: true,
    action: 'title-only',
    effectiveLlm: settings.llm,
    allowBody: false,
  };
}
