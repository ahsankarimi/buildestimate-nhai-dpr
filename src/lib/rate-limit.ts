export interface RateLimitRule {
  windowMs: number;
  maxRequests: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

const MAX_TRACKED_KEYS = 5_000;
const requestBuckets = new Map<string, number[]>();

export function checkSlidingWindowRateLimit(
  key: string,
  rule: RateLimitRule,
  nowMs: number = Date.now()
): RateLimitResult {
  const windowStart = nowMs - rule.windowMs;
  const existing = requestBuckets.get(key) ?? [];
  const active = existing.filter((ts) => ts > windowStart);

  if (active.length >= rule.maxRequests) {
    const oldest = active[0] ?? nowMs;
    const retryAfterMs = Math.max(1_000, oldest + rule.windowMs - nowMs);
    requestBuckets.set(key, active);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  active.push(nowMs);
  if (!requestBuckets.has(key) && requestBuckets.size >= MAX_TRACKED_KEYS) {
    // Evict oldest inserted key to keep memory strictly bounded
    const oldestKey = requestBuckets.keys().next().value;
    if (oldestKey !== undefined) {
      requestBuckets.delete(oldestKey);
    }
  }
  requestBuckets.set(key, active);

  return {
    allowed: true,
    remaining: Math.max(0, rule.maxRequests - active.length),
    retryAfterSeconds: 0,
  };
}

export function resetRateLimitBucketsForTest(): void {
  requestBuckets.clear();
}
