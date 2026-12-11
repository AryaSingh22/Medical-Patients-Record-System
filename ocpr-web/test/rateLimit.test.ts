import { test } from "node:test";
import assert from "node:assert/strict";
import { RedisWindowLimiter, UploadLimiter, redisConfigFromEnv } from "../src/lib/server/rateLimit.ts";
import { RateLimiter } from "../src/lib/uploadAuth.ts";

const config = { url: "https://redis.example", token: "t" };

// A tiny stand-in for the Upstash REST pipeline endpoint, backed by a Map.
function fakeRedis() {
  const store = new Map<string, number>();
  const calls: { url: string; auth: string | null; body: string[][] }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as string[][];
    calls.push({ url, auth: new Headers(init.headers).get("authorization"), body });
    const out = body.map(([cmd, key]) => {
      if (cmd === "INCR") {
        const next = (store.get(key) ?? 0) + 1;
        store.set(key, next);
        return { result: next };
      }
      return { result: 1 };
    });
    return new Response(JSON.stringify(out), { status: 200 });
  };
  return { store, calls, fetchImpl };
}

test("reads Upstash settings, then Vercel KV settings, and trims a trailing slash", () => {
  assert.deepEqual(
    redisConfigFromEnv({ UPSTASH_REDIS_REST_URL: "https://a.io/", UPSTASH_REDIS_REST_TOKEN: "x" }),
    { url: "https://a.io", token: "x" },
  );
  assert.deepEqual(
    redisConfigFromEnv({ KV_REST_API_URL: "https://kv.io", KV_REST_API_TOKEN: "y" }),
    { url: "https://kv.io", token: "y" },
  );
  assert.equal(redisConfigFromEnv({ UPSTASH_REDIS_REST_URL: "https://a.io" }), null);
  assert.equal(redisConfigFromEnv({}), null);
});

test("the Redis limiter allows up to the limit per window, per key", async () => {
  const redis = fakeRedis();
  const limiter = new RedisWindowLimiter(config, "upload", 2, 1000, redis.fetchImpl);
  assert.equal(await limiter.allow("a", 0), true);
  assert.equal(await limiter.allow("a", 10), true);
  assert.equal(await limiter.allow("a", 20), false);
  assert.equal(await limiter.allow("b", 20), true);
  assert.equal(await limiter.allow("a", 1000), true); // next window
  assert.equal(redis.calls[0].url, "https://redis.example/pipeline");
  assert.equal(redis.calls[0].auth, "Bearer t");
  assert.deepEqual(redis.calls[0].body, [["INCR", "ratelimit:upload:a:0"], ["PEXPIRE", "ratelimit:upload:a:0", "2000"]]);
});

test("counts kept in Redis survive a new limiter, as after a server restart", async () => {
  const redis = fakeRedis();
  const before = new RedisWindowLimiter(config, "upload", 2, 1000, redis.fetchImpl);
  await before.allow("a", 0);
  await before.allow("a", 1);
  const afterRestart = new RedisWindowLimiter(config, "upload", 2, 1000, redis.fetchImpl);
  assert.equal(await afterRestart.allow("a", 2), false);
});

test("the Redis limiter throws on an HTTP error or a command error", async () => {
  const httpError = new RedisWindowLimiter(config, "u", 1, 1000, async () => new Response("no", { status: 500 }));
  await assert.rejects(httpError.allow("a", 0), /HTTP 500/);
  const cmdError = new RedisWindowLimiter(config, "u", 1, 1000, async () =>
    new Response(JSON.stringify([{ error: "WRONGTYPE" }, { result: 1 }]), { status: 200 }),
  );
  await assert.rejects(cmdError.allow("a", 0), /WRONGTYPE/);
  const badBody = new RedisWindowLimiter(config, "u", 1, 1000, async () =>
    new Response(JSON.stringify({ nope: true }), { status: 200 }),
  );
  await assert.rejects(badBody.allow("a", 0), /bad response/);
});

test("UploadLimiter uses Redis when it works", async () => {
  const redis = fakeRedis();
  const limiter = new UploadLimiter(new RedisWindowLimiter(config, "u", 1, 1000, redis.fetchImpl), new RateLimiter(100, 1000));
  assert.equal(limiter.usesSharedStore, true);
  assert.equal(await limiter.allow("a", 0), true);
  assert.equal(await limiter.allow("a", 1), false);
});

test("UploadLimiter falls back to memory when Redis fails or isn't set", async () => {
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    const broken = new RedisWindowLimiter(config, "u", 100, 1000, async () => {
      throw new Error("network down");
    });
    const limiter = new UploadLimiter(broken, new RateLimiter(1, 1000));
    assert.equal(await limiter.allow("a", 0), true);
    assert.equal(await limiter.allow("a", 1), false);
    assert.equal(errors.length, 1); // warns once, not on every request
  } finally {
    console.error = original;
  }

  const memoryOnly = new UploadLimiter(null, new RateLimiter(1, 1000));
  assert.equal(memoryOnly.usesSharedStore, false);
  assert.equal(await memoryOnly.allow("a", 0), true);
  assert.equal(await memoryOnly.allow("a", 1), false);
});
