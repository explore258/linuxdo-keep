import { describe, expect, it } from 'vitest';
import {
  CircuitBreakerError,
  DiscourseRateLimiter,
  parseRetryAfterMs,
  type RetryableHttpError,
} from '@/core/discourse/rate-limiter';

describe('Discourse 串行限流器与退避熔断 (rate-limiter)', () => {
  it('解析 Retry-After 秒数与上限保护', () => {
    expect(parseRetryAfterMs('3')).toBe(3000);
    expect(parseRetryAfterMs('999')).toBe(60_000);
    expect(parseRetryAfterMs(null)).toBeUndefined();
  });

  it('遇到 429 遵守 Retry-After 自动重试并成功恢复', async () => {
    const sleeps: number[] = [];
    const limiter = new DiscourseRateLimiter({
      minIntervalMs: 0,
      maxRetries: 2,
      baseBackoffMs: 500,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });

    let calls = 0;
    const result = await limiter.schedule(async () => {
      calls++;
      if (calls === 1) {
        const err = new Error('Too Many Requests') as RetryableHttpError;
        err.status = 429;
        err.retryAfterMs = 1200;
        throw err;
      }
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(calls).toBe(2);
    expect(sleeps).toContain(1200);
    expect(limiter.failureCount).toBe(0);
  });

  it('长时间 Retry-After 不截短后自动重试', async () => {
    const limiter = new DiscourseRateLimiter({ sleepFn: async () => {} });
    let calls = 0;
    await expect(
      limiter.schedule(async () => {
        calls++;
        throw Object.assign(new Error('429'), {
          status: 429,
          retryAfterMs: parseRetryAfterMs('600'),
        });
      }),
    ).rejects.toThrow('HTTP 429');
    expect(calls).toBe(1);
  });

  it('对 404 非重试错误立即抛出且连续失败后触发熔断', async () => {
    const limiter = new DiscourseRateLimiter({
      minIntervalMs: 0,
      maxRetries: 2,
      maxConsecutiveFailures: 2,
      sleepFn: async () => undefined,
    });

    const fail404 = async () => {
      const err = new Error('Not Found') as RetryableHttpError;
      err.status = 404;
      throw err;
    };

    await expect(limiter.schedule(fail404)).rejects.toThrow('Not Found');
    await expect(limiter.schedule(fail404)).rejects.toThrow('Not Found');
    await expect(limiter.schedule(async () => 'never')).rejects.toBeInstanceOf(CircuitBreakerError);
  });
});
