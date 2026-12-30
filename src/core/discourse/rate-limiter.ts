export interface RateLimiterOptions {
  minIntervalMs?: number;
  jitterMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxConsecutiveFailures?: number;
  maxConsecutiveRateLimits?: number;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  randomFn?: () => number;
}

export class CircuitBreakerError extends Error {
  constructor(message = '连续触发限流或错误过多，已触发熔断保护，请稍后重试') {
    super(message);
    this.name = 'CircuitBreakerError';
  }
}

export class ForumAccessError extends Error {}

export class CloudflareChallengeError extends Error {
  constructor(message = '站点要求验证，已暂停。请先在论坛完成验证。') {
    super(message);
    this.name = 'CloudflareChallengeError';
  }
}

export class UnauthorizedDiscourseError extends Error {
  constructor(message = '当前浏览器尚未登录 Linux.do 或登录态已过期，请先登录后重试。') {
    super(message);
    this.name = 'UnauthorizedDiscourseError';
  }
}

export class RateLimitPauseError extends Error {
  constructor(
    message = '触发论坛请求频控 (HTTP 429)，已安全暂停并保存已完成进度，请稍后点击继续。',
  ) {
    super(message);
    this.name = 'RateLimitPauseError';
  }
}

export class AbortOperationError extends Error {
  constructor(message = '已按你的要求安全停止，已完成条目已全部落库保留。') {
    super(message);
    this.name = 'AbortOperationError';
  }
}

export interface RetryableHttpError extends Error {
  status?: number;
  retryAfterMs?: number;
}

export function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 60_000);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), 60_000);
  }
  return undefined;
}

export const waitForForum = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AbortOperationError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortOperationError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/** 串行限流器：支持拟人随机抖动、429 退避、可中断停止与风控熔断保护 */
export class DiscourseRateLimiter {
  private readonly minIntervalMs: number;
  private readonly jitterMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxConsecutiveFailures: number;
  private readonly maxConsecutiveRateLimits: number;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly randomFn: () => number;

  private lastRequestAt = 0;
  private consecutiveFailures = 0;
  private consecutiveRateLimits = 0;
  private queueTail: Promise<void> = Promise.resolve();

  constructor(options: RateLimiterOptions = {}) {
    this.minIntervalMs = options.minIntervalMs ?? 900;
    this.jitterMs = options.jitterMs ?? 0;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseBackoffMs = options.baseBackoffMs ?? 1500;
    this.maxConsecutiveFailures = options.maxConsecutiveFailures ?? 4;
    this.maxConsecutiveRateLimits = options.maxConsecutiveRateLimits ?? 2;
    this.sleepFn = options.sleepFn ?? waitForForum;
    this.randomFn = options.randomFn ?? Math.random;
  }

  get failureCount(): number {
    return this.consecutiveFailures;
  }

  reset(): void {
    this.consecutiveFailures = 0;
    this.consecutiveRateLimits = 0;
    this.lastRequestAt = 0;
  }

  schedule<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const run = async (): Promise<T> => {
      if (signal?.aborted) {
        throw new AbortOperationError();
      }
      if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
        throw new CircuitBreakerError();
      }

      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        if (signal?.aborted) {
          throw new AbortOperationError();
        }
        const elapsed = Date.now() - this.lastRequestAt;
        const jitter = this.jitterMs > 0 ? Math.round(this.randomFn() * this.jitterMs) : 0;
        const targetWait = this.minIntervalMs + jitter;
        if (this.lastRequestAt > 0 && elapsed < targetWait) {
          await this.sleepFn(targetWait - elapsed, signal);
        }
        if (signal?.aborted) {
          throw new AbortOperationError();
        }
        this.lastRequestAt = Date.now();

        try {
          const result = await task();
          this.consecutiveFailures = 0;
          this.consecutiveRateLimits = 0;
          return result;
        } catch (err) {
          // 硬熔断/停止/鉴权错误绝不重试，立即向上抛给编排器停手
          if (
            err instanceof CloudflareChallengeError ||
            err instanceof ForumAccessError ||
            err instanceof UnauthorizedDiscourseError ||
            err instanceof RateLimitPauseError ||
            err instanceof AbortOperationError
          ) {
            throw err;
          }
          if (signal?.aborted) {
            throw new AbortOperationError();
          }

          const httpErr = err as RetryableHttpError;
          const status = httpErr.status;

          if (status === 429) {
            this.consecutiveRateLimits++;
            if ((httpErr.retryAfterMs ?? 0) >= 60_000)
              throw new RateLimitPauseError('论坛要求较长等待（HTTP 429），已暂停。请稍后再继续。');
            if (this.consecutiveRateLimits >= this.maxConsecutiveRateLimits) {
              this.consecutiveFailures++;
              throw new RateLimitPauseError();
            }
          }

          const retryable =
            err instanceof TypeError || status === 429 || (status !== undefined && status >= 500);
          if (!retryable || attempt >= this.maxRetries) {
            this.consecutiveFailures++;
            throw err;
          }

          const backoffMs = httpErr.retryAfterMs ?? this.baseBackoffMs * 2 ** attempt;
          await this.sleepFn(backoffMs, signal);
        }
      }

      this.consecutiveFailures++;
      throw new CircuitBreakerError();
    };

    const next = this.queueTail.then(run, run);
    this.queueTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}
