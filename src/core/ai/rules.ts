import type { LocalRule } from '@/types';

export interface RuleMatchInput {
  title: string;
  discourseCategory: string;
  discourseTags: string[];
}

export interface RuleMatchResult {
  matchedRule: LocalRule;
  folderId: string;
  addTags: string[];
  skipAi: boolean;
}

/** 轻量本地前置规则引擎：命中明确板块/标签/标题正则时可免调大模型 */
export function evaluateLocalRules(
  input: RuleMatchInput,
  rules: LocalRule[],
): RuleMatchResult | null {
  const normalizedCategory = input.discourseCategory.trim().toLowerCase();
  const normalizedTags = input.discourseTags.map((t) => t.trim().toLowerCase());

  for (const rule of rules) {
    if (!rule.enabled) continue;

    const hasCondition = Boolean(
      rule.matchCategory?.trim() || rule.matchTag?.trim() || rule.titlePattern?.trim(),
    );
    if (!hasCondition) continue;

    if (rule.matchCategory?.trim()) {
      const targetCat = rule.matchCategory.trim().toLowerCase();
      if (!normalizedCategory.includes(targetCat)) continue;
    }

    if (rule.matchTag?.trim()) {
      const targetTag = rule.matchTag.trim().toLowerCase();
      if (!normalizedTags.some((t) => t === targetTag || t.includes(targetTag))) continue;
    }

    if (rule.titlePattern?.trim()) {
      try {
        const regex = new RegExp(rule.titlePattern.trim(), 'i');
        if (!regex.test(input.title)) continue;
      } catch {
        // 用户填写了非法正则时安全跳过该规则
        continue;
      }
    }

    return {
      matchedRule: rule,
      folderId: rule.targetFolderId,
      addTags: rule.addTags.map((t) => t.trim()).filter(Boolean),
      skipAi: rule.skipAi,
    };
  }

  return null;
}
