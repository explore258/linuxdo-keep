import { describe, expect, it } from 'vitest';
import { parseAiClassifyResponse } from '@/core/ai/parser';
import { buildClassifyPrompt, estimateTokens } from '@/core/ai/prompt';
import { DEFAULT_FOLDERS } from '@/types';
import llmFixtures from '../fixtures/llm-responses.json';

describe('AI Prompt 构建与结构化 JSON 容错解析', () => {
  const folders = DEFAULT_FOLDERS.map((f) => ({ ...f, createdAt: 1 }));

  it('Prompt 注入现有目录树与高频标签，且隐私模式下绝不泄露正文', () => {
    const secretBody = '绝密内板讨论内容_SECRET_BODY_XYZ';
    const prompt = buildClassifyPrompt({
      bookmark: {
        title: '某内部折腾记录',
        author: 'tester',
        discourseCategory: '深海',
        discourseTags: ['折腾'],
        postNumber: 1,
        url: 'https://linux.do/t/topic/1',
      },
      markdownBody: secretBody,
      folders,
      existingTags: ['Cloudflare', 'Docker'],
      maxInputChars: 2000,
      allowBody: false,
    });

    expect(prompt.system).toContain('教程攻略');
    expect(prompt.system).toContain('开源工具');
    expect(prompt.system).toContain('Cloudflare');
    expect(prompt.user).not.toContain(secretBody);
    expect(prompt.user).toContain('隐私脱敏模式');
    expect(prompt.estimatedTokens).toBeGreaterThan(100);
  });

  it('能正确解析纯 JSON、Markdown 代码块包裹 JSON 及带尾随逗号的 JSON', () => {
    const valid = parseAiClassifyResponse(llmFixtures.valid.choices[0]!.message.content);
    expect(valid.folder).toBe('教程攻略');
    expect(valid.confidence).toBeCloseTo(0.94);
    expect(valid.extractedLinks).toHaveLength(1);

    const wrapped = parseAiClassifyResponse(
      llmFixtures.markdownWrapped.choices[0]!.message.content,
    );
    expect(wrapped.folder).toBe('羊毛福利');
    expect(wrapped.timeliness).toBe('time-sensitive');

    const withTrailingComma = `说明文字：{"folder":"开源工具","tags":["CLI",],"summary":"一款命令行工具","contentType":"tool","timeliness":"evergreen","extractedLinks":[{"label":"非法","url":"not-a-url"},{"label":"官网","url":"https://example.com"}],"confidence":0.85,}`;
    const fixed = parseAiClassifyResponse(withTrailingComma);
    expect(fixed.folder).toBe('开源工具');
    expect(fixed.extractedLinks).toEqual([{ label: '官网', url: 'https://example.com/' }]);
  });

  it('畸形纯文本返回抛出明确错误', () => {
    expect(() =>
      parseAiClassifyResponse(llmFixtures.malformed.choices[0]!.message.content),
    ).toThrow(/未找到合法 JSON/);
  });

  it('aiTagMode 为 strict 且存在已有标签时注入严格标签约束，库为空时自动回退', () => {
    const strictPrompt = buildClassifyPrompt({
      bookmark: {
        title: 'Docker 部署说明',
        author: 'tester',
        discourseCategory: '开发调优',
        discourseTags: ['docker'],
        postNumber: 1,
        url: 'https://linux.do/t/topic/2',
      },
      markdownBody: '正文内容',
      folders,
      existingTags: ['Docker', 'Cloudflare'],
      maxInputChars: 2000,
      allowBody: true,
      aiTagMode: 'strict',
    });
    expect(strictPrompt.system).toContain('严格模式');
    expect(strictPrompt.system).toContain('严禁自造新标签');

    const emptyLibraryPrompt = buildClassifyPrompt({
      bookmark: {
        title: '冷启动帖子',
        author: 'tester',
        discourseCategory: '开发调优',
        discourseTags: [],
        postNumber: 1,
        url: 'https://linux.do/t/topic/3',
      },
      markdownBody: '正文内容',
      folders,
      existingTags: [],
      maxInputChars: 2000,
      allowBody: true,
      aiTagMode: 'strict',
    });
    expect(emptyLibraryPrompt.system).not.toContain('严禁自造新标签');
  });

  it('estimateTokens 对中英混排估算合理', () => {
    expect(estimateTokens('Hello world 你好世界')).toBeGreaterThan(3);
  });
});
