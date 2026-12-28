import type { LlmConfig } from '@/types';

export interface ChatCompletionResult {
  content: string;
  totalTokens?: number;
}

export class LlmClientError extends Error {
  readonly status?: number;
  readonly retryable: boolean;

  constructor(message: string, options?: { status?: number; retryable?: boolean }) {
    super(message);
    this.name = 'LlmClientError';
    this.status = options?.status;
    this.retryable = options?.retryable ?? false;
  }
}

export function normalizeChatCompletionsUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (!clean) {
    throw new LlmClientError('请先配置大模型 API Base URL');
  }
  if (clean.endsWith('/chat/completions')) {
    return clean;
  }
  return `${clean}/chat/completions`;
}

/** 判断大模型配置是否真正可执行：远程云端端点必须填写 API Key，本机回环地址（Ollama/LM Studio）允许留空 */
export function isLlmConfigured(config: Pick<LlmConfig, 'baseUrl' | 'apiKey' | 'model'>): boolean {
  const baseUrl = config.baseUrl.trim();
  const model = config.model.trim();
  if (!baseUrl || !model) return false;
  if (config.apiKey.trim()) return true;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      host.endsWith('.local')
    );
  } catch {
    return false;
  }
}

/** 零依赖轻量 OpenAI 兼容客户端（兼容 OpenAI/DeepSeek/Qwen/Gemini/OpenRouter/中转站/Ollama） */
export async function callChatCompletions(params: {
  config: Pick<LlmConfig, 'baseUrl' | 'apiKey' | 'model' | 'timeoutMs' | 'temperature'>;
  system: string;
  user: string;
  fetchImpl?: typeof fetch;
}): Promise<ChatCompletionResult> {
  const { config, system, user } = params;
  const fetchFn = params.fetchImpl ?? fetch;
  const endpoint = normalizeChatCompletionsUrl(config.baseUrl);

  const controller = new AbortController();
  const timeoutMs = Math.max(3_000, config.timeoutMs || 30_000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.apiKey.trim()) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: config.model.trim(),
        temperature: config.temperature ?? 0.2,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      const status = response.status;
      if (status === 401 || status === 403) {
        throw new LlmClientError(`鉴权失败 (HTTP ${status})，请检查 API Key 或模型权限`, {
          status,
          retryable: false,
        });
      }
      if (status === 429) {
        throw new LlmClientError('大模型接口触发限流 (HTTP 429)，稍后将自动重试', {
          status,
          retryable: true,
        });
      }
      throw new LlmClientError(
        `模型接口请求失败 (HTTP ${status}): ${errorBody.slice(0, 120) || response.statusText}`,
        { status, retryable: status >= 500 },
      );
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { total_tokens?: number };
    };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new LlmClientError('模型返回了空消息内容', { retryable: true });
    }

    return {
      content,
      totalTokens: data.usage?.total_tokens,
    };
  } catch (err) {
    if (err instanceof LlmClientError) throw err;
    if ((err as Error).name === 'AbortError') {
      throw new LlmClientError(`请求超时（>${Math.round(timeoutMs / 1000)}s）`, {
        retryable: true,
      });
    }
    throw new LlmClientError(`网络请求异常: ${(err as Error).message}`, {
      retryable: true,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function testLlmConnection(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; latencyMs?: number; error?: string }> {
  const start = Date.now();
  try {
    await callChatCompletions({
      config: {
        baseUrl: params.baseUrl,
        apiKey: params.apiKey,
        model: params.model,
        timeoutMs: params.timeoutMs ?? 15_000,
        temperature: 0,
      },
      system: 'Reply with OK only.',
      user: 'ping',
      fetchImpl: params.fetchImpl,
    });
    return { ok: true, latencyMs: Date.now() - start };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
