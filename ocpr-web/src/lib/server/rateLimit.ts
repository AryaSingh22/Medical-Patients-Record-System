// Upload limits that survive a server restart and are shared by every server instance.
// The counts live in Redis, reached over its REST API (Upstash, or Vercel KV which is
// Upstash underneath), so no extra package is needed. Without Redis settings, or while
// Redis can't be reached, the in-memory limiter is used instead so uploads keep working.

export type RedisRestConfig = { url: string; token: string };

type SyncLimiter = { allow(key: string, nowMs?: number): boolean };
type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Reads Upstash (or Vercel KV) REST settings; returns null when they aren't set. */
export function redisConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): RedisRestConfig | null {
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

/**
 * Fixed-window counter in Redis. Each window gets its own key, so a key that is never
 * touched again simply expires; nothing has to be cleaned up.
 */
export class RedisWindowLimiter {
  private readonly config: RedisRestConfig;
  private readonly name: string;
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly fetchImpl: FetchLike;

  constructor(
    config: RedisRestConfig,
    name: string,
    limit: number,
    windowMs: number,
    fetchImpl: FetchLike = (input, init) => fetch(input, init),
  ) {
    this.config = config;
    this.name = name;
    this.limit = limit;
    this.windowMs = windowMs;
    this.fetchImpl = fetchImpl;
  }

  /** Counts this request and says whether it is within the limit. Throws if Redis fails. */
  async allow(key: string, nowMs = Date.now()): Promise<boolean> {
    const bucket = Math.floor(nowMs / this.windowMs);
    const redisKey = `ratelimit:${this.name}:${key}:${bucket}`;
    const res = await this.fetchImpl(`${this.config.url}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        ["INCR", redisKey],
        ["PEXPIRE", redisKey, String(this.windowMs * 2)],
      ]),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Rate limit store returned HTTP ${res.status}`);
    const body = (await res.json()) as Array<{ result?: unknown; error?: string }>;
    const count = Array.isArray(body) ? body[0]?.result : undefined;
    if (typeof count !== "number") {
      throw new Error(`Rate limit store error: ${Array.isArray(body) ? body[0]?.error : "bad response"}`);
    }
    return count <= this.limit;
  }
}

/**
 * Uses Redis when it is configured and reachable, and the in-memory limiter otherwise.
 * Falling back keeps uploads working during a Redis outage, at the cost of per-instance limits
 * for that time.
 */
export class UploadLimiter {
  private readonly shared: RedisWindowLimiter | null;
  private readonly local: SyncLimiter;
  private warned = false;

  constructor(shared: RedisWindowLimiter | null, local: SyncLimiter) {
    this.shared = shared;
    this.local = local;
  }

  get usesSharedStore(): boolean {
    return this.shared !== null;
  }

  async allow(key: string, nowMs = Date.now()): Promise<boolean> {
    if (this.shared) {
      try {
        return await this.shared.allow(key, nowMs);
      } catch (err) {
        if (!this.warned) {
          console.error("Rate limit store unavailable, using in-memory limits:", err);
          this.warned = true;
        }
      }
    }
    return this.local.allow(key, nowMs);
  }
}
