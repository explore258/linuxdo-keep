// @vitest-environment node
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  callChatCompletions,
  type LlmClientError,
  normalizeChatCompletionsUrl,
  testLlmConnection,
} from '@/core/ai/client';
import {
  getSettings,
  patchSettings,
  sanitizeSettingsForExport,
  saveSettings,
} from '@/core/settings/store';
import { DEFAULT_SETTINGS } from '@/types';

const server = setupServer(
  http.post('https://llm.test/v1/chat/completions', ({ request }) => {
    const auth = request.headers.get('authorization');
    if (auth === 'Bearer bad-key') {
      return new HttpResponse('Unauthorized', { status: 401 });
    }
    if (auth === 'Bearer rate-limited') {
      return new HttpResponse('Too Many Requests', { status: 429 });
    }
    return HttpResponse.json({
      choices: [{ message: { content: 'OK' } }],
      usage: { total_tokens: 12 },
    });
  }),
);

describe('Settings 存储与轻量 OpenAI 兼容客户端', () => {
  beforeAll(() => server.listen());
  afterAll(() => server.close());
  afterEach(() => server.resetHandlers());

  it('Settings 读写、增量 patch 与导出脱敏准确', async () => {
    const initial = await getSettings();
    expect(initial.llm.model).toBe(DEFAULT_SETTINGS.llm.model);

    await saveSettings({
      ...initial,
      llm: { ...initial.llm, apiKey: 'sk-secret', model: 'deepseek-chat' },
    });

    const patched = await patchSettings({ theme: 'dark' });
    expect(patched.theme).toBe('dark');
    expect(patched.llm.model).toBe('deepseek-chat');
    expect(patched.llm.apiKey).toBe('sk-secret');

    const sanitized = sanitizeSettingsForExport(patched);
    expect(sanitized.llm.apiKey).toBe('');
  });

  it('normalizeChatCompletionsUrl 正确兼容带尾斜杠和完整端点地址', () => {
    expect(normalizeChatCompletionsUrl('https://api.example.com/v1/')).toBe(
      'https://api.example.com/v1/chat/completions',
    );
    expect(normalizeChatCompletionsUrl('https://api.example.com/v1/chat/completions')).toBe(
      'https://api.example.com/v1/chat/completions',
    );
  });

  it('callChatCompletions 与 testLlmConnection 正确处理成功、401 鉴权失败与 429 限流', async () => {
    const okRes = await testLlmConnection({
      baseUrl: 'https://llm.test/v1',
      apiKey: 'good-key',
      model: 'mock-gpt',
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.latencyMs).toBeGreaterThanOrEqual(0);

    const authFail = await testLlmConnection({
      baseUrl: 'https://llm.test/v1',
      apiKey: 'bad-key',
      model: 'mock-gpt',
    });
    expect(authFail.ok).toBe(false);
    expect(authFail.error).toContain('401');

    await expect(
      callChatCompletions({
        config: {
          baseUrl: 'https://llm.test/v1',
          apiKey: 'rate-limited',
          model: 'mock-gpt',
          timeoutMs: 5000,
          temperature: 0,
        },
        system: 's',
        user: 'u',
      }),
    ).rejects.toMatchObject({
      name: 'LlmClientError',
      status: 429,
      retryable: true,
    } satisfies Partial<LlmClientError>);
  });
});
