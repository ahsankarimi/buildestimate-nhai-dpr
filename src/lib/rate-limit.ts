import type { AppEnv } from "./env";

export interface RateLimitRule {
  windowMs: number;
  maxRequests: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  unavailable?: boolean;
}

const MAX_TRACKED_KEYS = 5_000;
const requestBuckets = new Map<string, number[]>();
const textEncoder = new TextEncoder();

export function isProductionDeploymentEnv(
  env: Pick<AppEnv, "NODE_ENV" | "VERCEL_ENV">
): boolean {
  if (env.VERCEL_ENV === "production") {
    return true;
  }
  return env.NODE_ENV === "production" && env.VERCEL_ENV !== "preview";
}

export function isDistributedRateLimitConfigured(
  env: Pick<AppEnv, "UPSTASH_REDIS_REST_URL" | "UPSTASH_REDIS_REST_TOKEN">
): boolean {
  return Boolean(env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN);
}

export async function hashRateLimitIdentifier(raw: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(raw)
  );
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 16; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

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

const ATOMIC_FIXED_WINDOW_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {current, ttl}
`.trim();

export async function checkDistributedRateLimit(params: {
  bucket: string;
  clientIp: string;
  rule: RateLimitRule;
  env: Pick<
    AppEnv,
    "NODE_ENV" | "VERCEL_ENV" | "UPSTASH_REDIS_REST_URL" | "UPSTASH_REDIS_REST_TOKEN"
  >;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<RateLimitResult> {
  const { bucket, clientIp, rule, env } = params;
  const hashedIp = await hashRateLimitIdentifier(`ip:${clientIp}`);
  const redisKey = `nhai_dpr:rl:${bucket}:${hashedIp}`;
  const isProd = isProductionDeploymentEnv(env);

  if (!isDistributedRateLimitConfigured(env)) {
    if (isProd) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: 60,
        unavailable: true,
      };
    }
    return checkSlidingWindowRateLimit(`${bucket}:${hashedIp}`, rule);
  }

  const baseUrl = env.UPSTASH_REDIS_REST_URL!.replace(/\/+$/, "");
  const token = env.UPSTASH_REDIS_REST_TOKEN!;
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const timeoutMs = params.timeoutMs ?? 3000;

  try {
    const response = await fetchFn(baseUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        "EVAL",
        ATOMIC_FIXED_WINDOW_LUA,
        "1",
        redisKey,
        String(rule.windowMs),
      ]),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`Upstash REST returned HTTP ${response.status}`);
    }

    const data = (await response.json()) as {
      result?: unknown;
      error?: string;
    };
    if (data.error || !Array.isArray(data.result) || data.result.length < 2) {
      throw new Error("Malformed Upstash rate-limit response");
    }

    const current = Number(data.result[0]);
    const pttlMs = Number(data.result[1]);
    if (!Number.isFinite(current) || !Number.isFinite(pttlMs)) {
      throw new Error("Non-numeric Upstash rate-limit response");
    }

    if (current > rule.maxRequests) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil(Math.max(1000, pttlMs) / 1000)),
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, rule.maxRequests - current),
      retryAfterSeconds: 0,
    };
  } catch {
    if (isProd) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: 60,
        unavailable: true,
      };
    }
    return checkSlidingWindowRateLimit(`${bucket}:${hashedIp}`, rule);
  }
}

export function resetRateLimitBucketsForTest(): void {
  requestBuckets.clear();
}
