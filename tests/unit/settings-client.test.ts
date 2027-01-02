// @vitest-environment node
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  callChatCompletions,
  isLlmConfigured,
  type LlmClientError,
  normalizeChatCompletionsUrl,
  shouldAttachDisableThinking,
  testLlmConnection,
} from '@/core/ai/client';
import {
  getReaderThemeClass,
  getSettings,
  getThemeDisplayName,
  isAppThemeDark,
  isDayAppTheme,
  isNightAppTheme,
  mergeSettings,
  patchSettings,
  resolveEffectiveReaderTheme,
  sanitizeSettingsForExport,
  saveSettings,
} from '@/core/settings/store';
import { DEFAULT_READER_PREFS, DEFAULT_SETTINGS } from '@/types';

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
    expect(initial.llm.providerName).toBe('DeepSeek');
    expect(initial.llm.baseUrl).toBe('https://api.deepseek.com');
    expect(initial.llm.model).toBe('deepseek-flash');
    expect(initial.llm.model).toBe(DEFAULT_SETTINGS.llm.model);

    // 新增 6 套护眼主题规范化、日夜归类、中文名称与阅读区类名映射
    for (const day of ['light', 'paper', 'sage', 'mist'] as const) {
      expect(isDayAppTheme(day)).toBe(true);
      expect(isAppThemeDark(day)).toBe(false);
      expect(mergeSettings({ theme: day }).dayTheme).toBe(day);
      expect(getReaderThemeClass(day)).toBe(`dokeep-reader-theme-${day}`);
      expect(getThemeDisplayName(day)).toBeTruthy();
    }
    for (const night of [
      'charcoal',
      'classic-dark',
      'warm-night',
      'forest',
      'oled',
      'nord',
      'dusk',
    ] as const) {
      expect(isNightAppTheme(night)).toBe(true);
      expect(isAppThemeDark(night)).toBe(true);
      expect(mergeSettings({ theme: night }).nightTheme).toBe(night);
      expect(getReaderThemeClass(night)).toBe(`dokeep-reader-theme-${night}`);
      expect(getThemeDisplayName(night)).toBeTruthy();
    }

    await saveSettings({
      ...initial,
      llm: { ...initial.llm, apiKey: 'sk-secret', model: 'deepseek-chat' },
    });

    const patched = await patchSettings({ theme: 'classic-dark' });
    expect(patched.theme).toBe('classic-dark');
    expect(patched.llm.model).toBe('deepseek-chat');
    expect(patched.llm.apiKey).toBe('sk-secret');

    const sanitized = sanitizeSettingsForExport(patched);
    expect(sanitized.llm.apiKey).toBe('');
  });

  it('T09 偏好往返：旧配置缺省 reader 字段安全回退，增量修改排版偏好不覆盖旧值与密钥', async () => {
    // 模拟 v1.4.0 旧配置（不含 reader，且含用户自定义旧参数与密钥/忽略名单）
    const legacyMerged = mergeSettings({
      llm: {
        ...DEFAULT_SETTINGS.llm,
        maxInputChars: 2200,
        timeoutMs: 30_000,
        aiTagMode: 'strict',
        apiKey: 'sk-legacy-keep',
      },
      autoMarkReadOnOpen: false,
      theme: 'dark' as unknown as import('@/types').AppTheme,
      nativeSync: {
        ...DEFAULT_SETTINGS.nativeSync,
        username: 'legacy_user',
        ignoredBookmarkIds: ['100:1', '200:3'],
      },
    });
    expect(legacyMerged.reader).toEqual(DEFAULT_READER_PREFS);
    expect(legacyMerged.llm.maxInputChars).toBe(2200);
    expect(legacyMerged.llm.timeoutMs).toBe(30_000);
    expect(legacyMerged.llm.aiTagMode).toBe('strict');
    expect(legacyMerged.autoMarkReadOnOpen).toBe(false);

    await saveSettings(legacyMerged);

    // 仅局部更新阅读排版偏好（Aa），不得覆盖旧参数、密钥、忽略列表或应用主题
    const updated = await patchSettings({
      reader: {
        fontFamily: 'serif',
        fontSize: 19,
        lineHeight: 2,
        paragraphGap: 19,
        paragraphIndent: 'long',
        contentWidth: 860,
        readingTheme: 'paper',
      },
    });
    expect(updated.reader).toEqual({
      ...DEFAULT_READER_PREFS,
      fontFamily: 'serif',
      fontSize: 19,
      lineHeight: 2,
      paragraphGap: 19,
      paragraphIndent: 'long',
      contentWidth: 860,
      readingTheme: 'paper',
    });

    const reloaded = await getSettings();
    expect(reloaded.reader.fontSize).toBe(19);
    expect(reloaded.reader.readingTheme).toBe('paper');
    expect(reloaded.reader.paragraphIndent).toBe('long');
    expect(reloaded.theme).toBe('classic-dark'); // 旧明确 'dark' 保留为经典深色，且与阅读主题独立
    expect(reloaded.llm.apiKey).toBe('sk-legacy-keep');
    expect(reloaded.llm.maxInputChars).toBe(2200);
    expect(reloaded.autoMarkReadOnOpen).toBe(false);
    expect(reloaded.nativeSync.ignoredBookmarkIds).toEqual(['100:1', '200:3']);

    // 非法字段值安全回退默认值
    const corrupted = mergeSettings({
      reader: {
        fontSize: 999 as unknown as 17,
        paragraphIndent: 'invalid',
        readingTheme: 'neon' as unknown as 'charcoal',
      } as unknown as typeof DEFAULT_READER_PREFS,
    });
    expect(corrupted.reader.paragraphIndent).toBe('off');
    expect(corrupted.reader.fontSize).toBe(DEFAULT_READER_PREFS.fontSize);
    expect(corrupted.reader.readingTheme).toBe(DEFAULT_READER_PREFS.readingTheme);

    // 旧版夜间与跟随主题兼容映射，并保留已存字号、行距、段距、宽度与字体
    const legacyDark = mergeSettings({
      theme: 'light',
      reader: {
        fontFamily: 'serif',
        fontSize: 19,
        lineHeight: 1.78,
        paragraphGap: 12,
        contentWidth: 720,
        readingTheme: 'dark' as unknown as 'charcoal',
        expandAiSummary: false,
        autoShowOutline: false,
        rememberReadingPosition: true,
      } as typeof DEFAULT_READER_PREFS,
    });
    expect(legacyDark.reader).toEqual({
      fontFamily: 'serif',
      fontSize: 19,
      lineHeight: 1.78,
      paragraphGap: 12,
      contentWidth: 720,
      readingTheme: 'classic-dark',
      paragraphIndent: 'off',
      expandAiSummary: false,
      autoShowOutline: false,
      rememberReadingPosition: true,
    });

    const legacyFollowLight = mergeSettings({
      theme: 'light',
      reader: {
        ...DEFAULT_READER_PREFS,
        readingTheme: 'follow',
      },
    });
    expect(legacyFollowLight.reader.readingTheme).toBe('follow');
    expect(resolveEffectiveReaderTheme('follow', 'light', true)).toBe('light');
    expect(resolveEffectiveReaderTheme('follow', 'system', false)).toBe('light');
    expect(resolveEffectiveReaderTheme('follow', 'system', true)).toBe('charcoal');
    expect(resolveEffectiveReaderTheme('follow', 'dark', false)).toBe('classic-dark');
    expect(resolveEffectiveReaderTheme('follow', 'classic-dark', false)).toBe('classic-dark');
    expect(resolveEffectiveReaderTheme('follow', 'warm-night', false)).toBe('warm-night');
    expect(resolveEffectiveReaderTheme('follow', 'paper', false)).toBe('paper');
    expect(resolveEffectiveReaderTheme('warm-night', 'light', false)).toBe('warm-night');
    expect(resolveEffectiveReaderTheme('paper', 'dark', true)).toBe('paper');

    // 连续并发 patchSettings（如快速连点 Aa 多项开关）串行写队列不丢字段
    await Promise.all([
      patchSettings({ reader: { fontFamily: 'mono' } }),
      patchSettings({ reader: { fontSize: 21 } }),
      patchSettings({ reader: { contentWidth: 580 } }),
      patchSettings({ reader: { readingTheme: 'light' } }),
    ]);
    const afterBurst = await getSettings();
    expect(afterBurst.reader.fontFamily).toBe('mono');
    expect(afterBurst.reader.fontSize).toBe(21);
    expect(afterBurst.reader.contentWidth).toBe(580);
    expect(afterBurst.reader.readingTheme).toBe('light');
  });

  it('onboardingDismissed 与 onboardingCompletedAt 默认缺省且完整保留，更新时绝不覆盖老用户字段', async () => {
    const fresh = mergeSettings(undefined);
    expect(fresh.onboardingDismissed).toBeUndefined();
    expect(fresh.onboardingCompletedAt).toBeUndefined();

    // 模拟老用户已有完整配置（不含新手引导字段）
    const existing = mergeSettings({
      theme: 'nord',
      autoMarkReadOnOpen: false,
      llm: {
        ...DEFAULT_SETTINGS.llm,
        apiKey: 'sk-old-user-key',
        model: 'deepseek-chat',
      },
      nativeSync: {
        ...DEFAULT_SETTINGS.nativeSync,
        username: 'veteran',
        ignoredBookmarkIds: ['42:1'],
      },
    });
    expect(existing.onboardingDismissed).toBeUndefined();
    expect(existing.onboardingCompletedAt).toBeUndefined();
    await saveSettings(existing);

    const completedAt = 1770000000000;
    const afterOnboarding = await patchSettings({
      onboardingDismissed: true,
      onboardingCompletedAt: completedAt,
    });
    expect(afterOnboarding.onboardingDismissed).toBe(true);
    expect(afterOnboarding.onboardingCompletedAt).toBe(completedAt);
    expect(afterOnboarding.theme).toBe('nord');
    expect(afterOnboarding.autoMarkReadOnOpen).toBe(false);
    expect(afterOnboarding.llm.apiKey).toBe('sk-old-user-key');
    expect(afterOnboarding.llm.model).toBe('deepseek-chat');
    expect(afterOnboarding.nativeSync.username).toBe('veteran');
    expect(afterOnboarding.nativeSync.ignoredBookmarkIds).toEqual(['42:1']);

    const persisted = await getSettings();
    expect(persisted.onboardingDismissed).toBe(true);
    expect(persisted.onboardingCompletedAt).toBe(completedAt);

    // 非法类型字段安全清理为 undefined
    const invalid = mergeSettings({
      onboardingDismissed: 'yes' as unknown as boolean,
      onboardingCompletedAt: Number.NaN,
    });
    expect(invalid.onboardingDismissed).toBeUndefined();
    expect(invalid.onboardingCompletedAt).toBeUndefined();
  });

  it('normalizeChatCompletionsUrl 正确兼容带尾斜杠和完整端点地址，且 isLlmConfigured 区分远程必填 Key 与本地 Ollama', () => {
    expect(normalizeChatCompletionsUrl('https://api.example.com/v1/')).toBe(
      'https://api.example.com/v1/chat/completions',
    );
    expect(normalizeChatCompletionsUrl('https://api.example.com/v1/chat/completions')).toBe(
      'https://api.example.com/v1/chat/completions',
    );

    // 默认远程地址但未填 API Key 视为未配置（防止静默向云端发无效请求）
    expect(isLlmConfigured(DEFAULT_SETTINGS.llm)).toBe(false);
    // 远程地址填入 Key 视为已配置
    expect(
      isLlmConfigured({
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-ok',
        model: 'gpt-4o-mini',
      }),
    ).toBe(true);
    // 本机 Ollama / 127.0.0.1 允许留空 API Key
    expect(
      isLlmConfigured({
        baseUrl: 'http://localhost:11434/v1',
        apiKey: '',
        model: 'qwen2.5:7b',
      }),
    ).toBe(true);
    expect(
      isLlmConfigured({
        baseUrl: 'http://127.0.0.1:8080/v1',
        apiKey: '',
        model: 'local-llm',
      }),
    ).toBe(true);
    // 局域网私有 IP（如家庭 NAS Ollama）同样允许留空 API Key
    expect(
      isLlmConfigured({
        baseUrl: 'http://192.168.1.50:11434/v1',
        apiKey: '',
        model: 'qwen2.5:7b',
      }),
    ).toBe(true);
    expect(
      isLlmConfigured({
        baseUrl: 'http://10.0.0.8:8000/v1',
        apiKey: '',
        model: 'vllm-model',
      }),
    ).toBe(true);

    expect(shouldAttachDisableThinking('https://api.deepseek.com', 'deepseek-flash')).toBe(true);
    expect(shouldAttachDisableThinking('https://relay.example.com/v1', 'deepseek-flash')).toBe(
      true,
    );
    expect(shouldAttachDisableThinking('https://api.openai.com/v1', 'gpt-4o-mini')).toBe(false);
  });

  it('DeepSeek / 推理模型默认自动附带关闭思考参数，遇到严格中转站 400 时自动剥离重试，并兼容数组/思考返回体', async () => {
    const receivedBodies: Array<Record<string, unknown>> = [];

    server.use(
      // 1. DeepSeek 官方端点：验证附带 thinking: { type: 'disabled' } 与 max_tokens
      http.post('https://api.deepseek.com/chat/completions', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        receivedBodies.push(body);
        return HttpResponse.json({
          choices: [{ message: { content: 'OK' } }],
          usage: { total_tokens: 6 },
        });
      }),
      // 2. 严格中转站：第一次含 thinking / temperature 返回 400，第二次剥离后成功
      http.post('https://strict-relay.test/v1/chat/completions', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        receivedBodies.push(body);
        if ('thinking' in body || 'temperature' in body) {
          return new HttpResponse('Unsupported parameter: thinking and temperature', {
            status: 400,
          });
        }
        return HttpResponse.json({
          choices: [
            {
              message: {
                content: [{ type: 'text', text: '{"folder":"AI 与模型"}' }],
              },
            },
          ],
          usage: { total_tokens: 18 },
        });
      }),
      // 3. 仅返回 reasoning_content 的推理连通测试
      http.post('https://reasoning-only.test/v1/chat/completions', () =>
        HttpResponse.json({
          choices: [{ message: { content: '', reasoning_content: 'ping ok' } }],
        }),
      ),
    );

    const dsRes = await testLlmConnection({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-ds',
      model: 'deepseek-flash',
      disableThinking: true,
    });
    expect(dsRes.ok).toBe(true);
    expect(dsRes.thinkingDisabled).toBe(true);
    expect(dsRes.endpoint).toBe('https://api.deepseek.com/chat/completions');
    expect(receivedBodies[0]?.thinking).toEqual({ type: 'disabled' });
    expect(receivedBodies[0]?.max_tokens).toBe(16);

    const relayRes = await callChatCompletions({
      config: {
        baseUrl: 'https://strict-relay.test/v1',
        apiKey: 'sk-relay',
        model: 'deepseek-flash',
        timeoutMs: 10_000,
        temperature: 0.2,
        disableThinking: true,
      },
      system: 'sys',
      user: 'usr',
    });
    expect(relayRes.content).toBe('{"folder":"AI 与模型"}');
    expect(receivedBodies).toHaveLength(3);
    expect(receivedBodies[1]?.thinking).toEqual({ type: 'disabled' });
    expect('thinking' in (receivedBodies[2] ?? {})).toBe(false);
    expect('temperature' in (receivedBodies[2] ?? {})).toBe(false);

    const reasoningPing = await testLlmConnection({
      baseUrl: 'https://reasoning-only.test/v1',
      apiKey: 'sk-r',
      model: 'custom-reasoner',
      disableThinking: false,
    });
    expect(reasoningPing.ok).toBe(true);
  });

  it('jsonMode 仅因 response_format 返回 400 时精准剥离 response_format，绝不误撤 thinking: disabled', async () => {
    const sent: Array<Record<string, unknown>> = [];
    server.use(
      http.post('https://no-json-mode.test/v1/chat/completions', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        sent.push(body);
        if ('response_format' in body) {
          return new HttpResponse('response_format json_object is not supported', { status: 400 });
        }
        return HttpResponse.json({
          choices: [{ message: { content: '{"folder":"教程攻略"}' } }],
          usage: { total_tokens: 20 },
        });
      }),
    );

    const res = await callChatCompletions({
      config: {
        baseUrl: 'https://no-json-mode.test/v1',
        apiKey: 'sk-test',
        model: 'deepseek-flash',
        timeoutMs: 10_000,
        temperature: 0.2,
        disableThinking: true,
      },
      system: 'sys',
      user: 'usr',
      maxTokens: 380,
      jsonMode: true,
    });

    expect(res.content).toBe('{"folder":"教程攻略"}');
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.response_format).toEqual({ type: 'json_object' });
    expect(sent[0]?.thinking).toEqual({ type: 'disabled' });
    // 第二次重试仅剥离 response_format，必须保留 thinking: disabled 和 max_tokens
    expect('response_format' in (sent[1] ?? {})).toBe(false);
    expect(sent[1]?.thinking).toEqual({ type: 'disabled' });
    expect(sent[1]?.max_tokens).toBe(380);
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
