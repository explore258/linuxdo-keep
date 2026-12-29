import type { LlmConfig } from '@/types';

export interface ChatCompletionResult {
  content: string;
  totalTokens?: number;
  latencyMs: number;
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

function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host === '0.0.0.0' ||
    host.endsWith('.local')
  ) {
    return true;
  }
  // 放行常见局域网私有 IPv4（如家庭 NAS / 局域网 Ollama / vLLM）
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const match172 = host.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (match172?.[1]) {
    const second = Number(match172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

/** 判断大模型配置是否真正可执行：远程云端端点必须填写 API Key，本机及局域网地址允许留空 */
export function isLlmConfigured(config: Pick<LlmConfig, 'baseUrl' | 'apiKey' | 'model'>): boolean {
  const baseUrl = config.baseUrl.trim();
  const model = config.model.trim();
  if (!baseUrl || !model) return false;
  if (config.apiKey.trim()) return true;
  try {
    return isLocalOrPrivateHost(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

/**
 * 判断当前接口/模型是否适合附带 `thinking: { type: 'disabled' }` 关闭深度思考：
 * - DeepSeek（含 deepseek-flash / deepseek-v4 等默认开启思考的模型）
 * - 智谱 GLM、字节豆包、Kimi 等同规范端点
 * 注：若部分第三方中转站不识别该字段返回 400/422，客户端会自动剥离该字段后无感重试一次。
 */
export function shouldAttachDisableThinking(baseUrl: string, model: string): boolean {
  const lowerModel = model.trim().toLowerCase();
  if (/(deepseek|glm-4\.[5-9]|glm-5|doubao|kimi)/i.test(lowerModel)) {
    return true;
  }
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return (
      host === 'api.deepseek.com' ||
      host.endsWith('.deepseek.com') ||
      host.endsWith('.bigmodel.cn') ||
      host.endsWith('.volces.com')
    );
  } catch {
    return false;
  }
}

interface RawChatMessage {
  content?: string | Array<{ type?: string; text?: string }> | null;
  reasoning_content?: string | null;
}

function extractMessageText(
  message: RawChatMessage | undefined,
  allowReasoningFallback = false,
): string | null {
  if (!message) return null;
  if (typeof message.content === 'string' && message.content.trim()) {
    return message.content;
  }
  if (Array.isArray(message.content)) {
    const joined = message.content
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
      .trim();
    if (joined) return joined;
  }
  if (
    allowReasoningFallback &&
    typeof message.reasoning_content === 'string' &&
    message.reasoning_content.trim()
  ) {
    return message.reasoning_content;
  }
  return null;
}

/** 零依赖轻量 OpenAI 兼容客户端（兼容 OpenAI/DeepSeek/Qwen/GLM/Gemini/OpenRouter/中转站/Ollama） */
export async function callChatCompletions(params: {
  config: Pick<
    LlmConfig,
    'baseUrl' | 'apiKey' | 'model' | 'timeoutMs' | 'temperature' | 'disableThinking'
  >;
  system: string;
  user: string;
  maxTokens?: number;
  jsonMode?: boolean;
  allowReasoningFallback?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<ChatCompletionResult> {
  const { config, system, user } = params;
  const fetchFn = params.fetchImpl ?? fetch;
  const endpoint = normalizeChatCompletionsUrl(config.baseUrl);
  const timeoutMs = Math.max(3_000, config.timeoutMs || 45_000);
  const startTime = Date.now();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.apiKey.trim()) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const wantDisableThinking =
    config.disableThinking !== false && shouldAttachDisableThinking(config.baseUrl, config.model);

  interface AttemptOptions {
    includeThinkingParam: boolean;
    includeTemperature: boolean;
    includeJsonMode: boolean;
  }

  const executeOnce = async (
    opts: AttemptOptions,
  ): Promise<
    | { ok: true; result: ChatCompletionResult }
    | { ok: false; status: number; body: string; statusText: string }
  > => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const payload: Record<string, unknown> = {
      model: config.model.trim(),
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    };
    if (opts.includeTemperature && typeof config.temperature === 'number') {
      payload.temperature = config.temperature;
    }
    if (typeof params.maxTokens === 'number' && params.maxTokens > 0) {
      payload.max_tokens = params.maxTokens;
    }
    if (opts.includeJsonMode) {
      payload.response_format = { type: 'json_object' };
    }
    if (opts.includeThinkingParam) {
      payload.thinking = { type: 'disabled' };
    }

    try {
      const response = await fetchFn(endpoint, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        return {
          ok: false,
          status: response.status,
          body: errorBody,
          statusText: response.statusText,
        };
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: RawChatMessage }>;
        usage?: { total_tokens?: number };
      };
      const content = extractMessageText(
        data.choices?.[0]?.message,
        Boolean(params.allowReasoningFallback),
      );
      if (!content) {
        throw new LlmClientError('模型返回了空消息内容', { retryable: true });
      }

      return {
        ok: true,
        result: {
          content,
          totalTokens: data.usage?.total_tokens,
          latencyMs: Date.now() - startTime,
        },
      };
    } catch (err) {
      if (err instanceof LlmClientError) throw err;
      if ((err as Error).name === 'AbortError') {
        throw new LlmClientError(
          `请求超时（>${Math.round(timeoutMs / 1000)}s），可检查代理分流、确认开启「关闭深度思考」或适当调大超时秒数`,
          { retryable: true },
        );
      }
      const rawMsg = (err as Error).message || '未知网络错误';
      const hint = /failed to fetch/i.test(rawMsg)
        ? '（可能是代理中断、CORS 受限或尚未授权该接口域名）'
        : '';
      throw new LlmClientError(`网络请求异常: ${rawMsg}${hint}`, {
        retryable: true,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let opts: AttemptOptions = {
    includeThinkingParam: wantDisableThinking,
    includeTemperature: true,
    includeJsonMode: Boolean(params.jsonMode),
  };

  let attempt = await executeOnce(opts);

  // 精准分步降级：遇到 400/422 仅优先剥离报错提及的可选参数，避免因 response_format/temperature 报错而误撤 thinking: disabled
  for (
    let retry = 0;
    retry < 2 && !attempt.ok && (attempt.status === 400 || attempt.status === 422);
    retry++
  ) {
    const bodyLower = attempt.body.toLowerCase();
    const mentionsJson = bodyLower.includes('response_format') || bodyLower.includes('json_object');
    const mentionsTemp = bodyLower.includes('temperature');
    const mentionsThinking = bodyLower.includes('thinking');

    const nextOpts: AttemptOptions = { ...opts };

    if (mentionsJson && nextOpts.includeJsonMode) {
      nextOpts.includeJsonMode = false;
    }
    if (mentionsTemp && nextOpts.includeTemperature) {
      nextOpts.includeTemperature = false;
    }
    if (mentionsThinking && nextOpts.includeThinkingParam) {
      nextOpts.includeThinkingParam = false;
    }

    const changed =
      nextOpts.includeJsonMode !== opts.includeJsonMode ||
      nextOpts.includeTemperature !== opts.includeTemperature ||
      nextOpts.includeThinkingParam !== opts.includeThinkingParam;

    if (!changed) {
      // 报错未明确点名时：先剥离非核心扩展项（保留 thinking: disabled 提速），仍失败才最后剥离 thinking
      if (nextOpts.includeJsonMode || nextOpts.includeTemperature) {
        nextOpts.includeJsonMode = false;
        nextOpts.includeTemperature = false;
      } else if (nextOpts.includeThinkingParam) {
        nextOpts.includeThinkingParam = false;
      } else {
        break;
      }
    }

    opts = nextOpts;
    attempt = await executeOnce(opts);
  }

  if (attempt.ok) {
    return attempt.result;
  }

  const { status, body, statusText } = attempt;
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
    `模型接口请求失败 (HTTP ${status}): ${body.slice(0, 140) || statusText}`,
    { status, retryable: status >= 500 },
  );
}

export async function testLlmConnection(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  disableThinking?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  latencyMs?: number;
  endpoint?: string;
  thinkingDisabled?: boolean;
  error?: string;
}> {
  const start = Date.now();
  let endpoint: string | undefined;
  try {
    endpoint = normalizeChatCompletionsUrl(params.baseUrl);
    const thinkingDisabled =
      params.disableThinking !== false && shouldAttachDisableThinking(params.baseUrl, params.model);
    await callChatCompletions({
      config: {
        baseUrl: params.baseUrl,
        apiKey: params.apiKey,
        model: params.model,
        timeoutMs: params.timeoutMs ?? 45_000,
        temperature: 0,
        disableThinking: params.disableThinking,
      },
      system: 'Reply with OK only.',
      user: 'ping',
      // 关闭思考时限制极小输出提升响应速度；开启思考时放宽输出避免思考占满预算
      maxTokens: thinkingDisabled ? 16 : undefined,
      allowReasoningFallback: true,
      fetchImpl: params.fetchImpl,
    });
    return { ok: true, latencyMs: Date.now() - start, endpoint, thinkingDisabled };
  } catch (err) {
    return { ok: false, endpoint, error: (err as Error).message };
  }
}
