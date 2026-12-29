import { describe, expect, it } from 'vitest';
import { parseAiClassifyResponse } from '@/core/ai/parser';
import { buildClassifyPrompt, estimateTokens } from '@/core/ai/prompt';
import { DEFAULT_FOLDERS } from '@/types';
import llmFixtures from '../fixtures/llm-responses.json';

describe('AI Prompt 构建与结构化 JSON 容错解析', () => {
  const folders = DEFAULT_FOLDERS.map((f) => ({ ...f, createdAt: 1 }));

  it('普通模式复用分类和标签，隐私模式仅附带标题与原标签', () => {
    const secretBody = '绝密内板讨论内容_SECRET_BODY_XYZ';
    const input = {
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
    };
    const normal = buildClassifyPrompt({ ...input, allowBody: true });
    expect(normal.system).toContain('教程攻略');
    expect(normal.system).toContain('Cloudflare');
    const prompt = buildClassifyPrompt(input);
    expect(prompt.user).toBe('标题：某内部折腾记录\n原标签：折腾');
    expect(prompt.system).not.toMatch(
      /教程攻略|开源工具|Cloudflare|Docker|tester|深海|SECRET_BODY/,
    );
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

  it('同帖已有归类（inheritedFolderName）走超轻 Prompt，省略全套目录树显著减少输入 Token', () => {
    const longBody = '配置说明步骤。'.repeat(260);
    const fullPrompt = buildClassifyPrompt({
      bookmark: {
        title: 'Docker 调优实战',
        author: 'alice',
        discourseCategory: '开发调优',
        discourseTags: ['docker'],
        postNumber: 1,
        url: 'https://linux.do/t/topic/8',
      },
      markdownBody: longBody,
      folders,
      existingTags: ['Docker', 'Linux'],
      maxInputChars: 1400,
      allowBody: true,
    });

    const lightPrompt = buildClassifyPrompt({
      bookmark: {
        title: 'Docker 调优实战',
        author: 'bob',
        discourseCategory: '开发调优',
        discourseTags: ['docker'],
        postNumber: 14,
        url: 'https://linux.do/t/topic/8/14',
      },
      markdownBody: longBody,
      folders,
      existingTags: ['Docker', 'Linux'],
      maxInputChars: 1400,
      allowBody: true,
      inheritedFolderName: '教程攻略',
    });

    expect(lightPrompt.system).toContain('同帖已归属分类：教程攻略');
    expect(lightPrompt.system).not.toContain('羊毛福利');
    expect(lightPrompt.estimatedTokens).toBeLessThan(fullPrompt.estimatedTokens);
  });
});
