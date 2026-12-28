export interface RateLimiterOptions {
  minIntervalMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxConsecutiveFailures?: number;
  sleepFn?: (ms: number) => Promise<void>;
}

export class CircuitBreakerError extends Error {
  constructor(message = '连续触发限流或错误过多，已触发熔断保护，请稍后重试') {
    super(message);
    this.name = 'CircuitBreakerError';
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

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 串行限流器：防止触发 Discourse 429 与 Cloudflare 风控 */
export class DiscourseRateLimiter {
  private readonly minIntervalMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxConsecutiveFailures: number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  private lastRequestAt = 0;
  private consecutiveFailures = 0;
  private queueTail: Promise<void> = Promise.resolve();

  constructor(options: RateLimiterOptions = {}) {
    this.minIntervalMs = options.minIntervalMs ?? 900;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseBackoffMs = options.baseBackoffMs ?? 1500;
    this.maxConsecutiveFailures = options.maxConsecutiveFailures ?? 4;
    this.sleepFn = options.sleepFn ?? defaultSleep;
  }

  get failureCount(): number {
    return this.consecutiveFailures;
  }

  reset(): void {
    this.consecutiveFailures = 0;
    this.lastRequestAt = 0;
  }

  schedule<T>(task: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
        throw new CircuitBreakerError();
      }

      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        const elapsed = Date.now() - this.lastRequestAt;
        if (this.lastRequestAt > 0 && elapsed < this.minIntervalMs) {
          await this.sleepFn(this.minIntervalMs - elapsed);
        }
        this.lastRequestAt = Date.now();

        try {
          const result = await task();
          this.consecutiveFailures = 0;
          return result;
        } catch (err) {
          const httpErr = err as RetryableHttpError;
          const status = httpErr.status;
          const retryable = status === 429 || (status !== undefined && status >= 500);

          if (!retryable || attempt >= this.maxRetries) {
            this.consecutiveFailures++;
            throw err;
          }

          const backoffMs = httpErr.retryAfterMs ?? this.baseBackoffMs * 2 ** attempt;
          await this.sleepFn(backoffMs);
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
