import { describe, expect, it } from 'vitest';
import { resolvePrivacyDecision } from '@/core/ai/privacy';
import { evaluateLocalRules } from '@/core/ai/rules';
import { DEFAULT_SETTINGS, type LocalRule } from '@/types';

describe('隐私板块防线与前置本地规则', () => {
  it('隐私板块分别正确路由到 skip / title-only / local-only', () => {
    const skipDecision = resolvePrivacyDecision('深海潜水区', {
      ...DEFAULT_SETTINGS,
      privacy: { ...DEFAULT_SETTINGS.privacy, strategy: 'skip' },
    });
    expect(skipDecision.action).toBe('skip');
    expect(skipDecision.allowBody).toBe(false);

    const titleOnly = resolvePrivacyDecision('搞七捻三', {
      ...DEFAULT_SETTINGS,
      privacy: { ...DEFAULT_SETTINGS.privacy, strategy: 'title-only' },
    });
    expect(titleOnly.action).toBe('title-only');
    expect(titleOnly.allowBody).toBe(false);

    const localOnly = resolvePrivacyDecision('内板讨论', {
      ...DEFAULT_SETTINGS,
      privacy: {
        ...DEFAULT_SETTINGS.privacy,
        strategy: 'local-only',
        localBaseUrl: 'http://127.0.0.1:11434/v1',
        localModel: 'qwen2.5:14b',
      },
    });
    expect(localOnly.action).toBe('local-only');
    expect(localOnly.allowBody).toBe(true);
    expect(localOnly.effectiveLlm.baseUrl).toBe('http://127.0.0.1:11434/v1');
    expect(localOnly.effectiveLlm.apiKey).toBe('');

    expect(resolvePrivacyDecision('  ', DEFAULT_SETTINGS).allowBody).toBe(false);
    const normal = resolvePrivacyDecision('开发调优', DEFAULT_SETTINGS);
    expect(normal.action).toBe('normal');
    expect(normal.allowBody).toBe(true);
  });

  it('本地前置规则按条件匹配且安全容忍非法正则表达式', () => {
    const rules: LocalRule[] = [
      {
        id: 'r1',
        name: '损坏的正则',
        enabled: true,
        titlePattern: '[unclosed(',
        targetFolderId: 'tools',
        addTags: [],
        skipAi: true,
      },
      {
        id: 'r2',
        name: '羊毛直达',
        enabled: true,
        matchCategory: '福利',
        titlePattern: '白嫖|免费额度',
        targetFolderId: 'deals',
        addTags: ['羊毛', '限免'],
        skipAi: true,
      },
    ];

    const matched = evaluateLocalRules(
      {
        title: '年末白嫖 50 美元云厂商免费额度',
        discourseCategory: '福利羊毛',
        discourseTags: ['gpu'],
      },
      rules,
    );

    expect(matched).not.toBeNull();
    expect(matched?.folderId).toBe('deals');
    expect(matched?.addTags).toEqual(['羊毛', '限免']);
    expect(matched?.skipAi).toBe(true);
  });
});
