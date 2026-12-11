import { NextResponse } from "next/server";
import { getStorageClient } from "@/lib/server/storage";
import { RedisWindowLimiter, UploadLimiter, redisConfigFromEnv } from "@/lib/server/rateLimit";
import { RateLimiter, UPLOAD_AUTH_HEADER, verifyUploadAuth } from "@/lib/uploadAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 10 * 1024 * 1024;
// Creating a record uploads the record and one keyring per reader, so leave room for that.
const WINDOW_MS = 10 * 60 * 1000;
const ADDRESS_LIMIT = 60;
const IP_LIMIT = 120;
// With UPSTASH_REDIS_REST_URL/TOKEN (or Vercel KV's KV_REST_API_URL/TOKEN) set, counts are kept
// in Redis, so a restart or a second server instance doesn't reset them.
const redis = redisConfigFromEnv();
const perAddress = new UploadLimiter(
  redis && new RedisWindowLimiter(redis, "upload-address", ADDRESS_LIMIT, WINDOW_MS),
  new RateLimiter(ADDRESS_LIMIT, WINDOW_MS),
);
const perIp = new UploadLimiter(
  redis && new RedisWindowLimiter(redis, "upload-ip", IP_LIMIT, WINDOW_MS),
  new RateLimiter(IP_LIMIT, WINDOW_MS),
);

function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
}

// Uploads the request body to IPFS and returns its CID. The browser sends
// already-encrypted bytes; the storage credentials stay on the server.
// Each request must carry a wallet signature, so the app's storage space can't be
// used by anyone who finds the endpoint.
export async function POST(req: Request) {
  const auth = verifyUploadAuth(req.headers.get(UPLOAD_AUTH_HEADER));
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }
  if (!(await perIp.allow(clientIp(req))) || !(await perAddress.allow(auth.address))) {
    return NextResponse.json({ error: "Too many uploads, try again in a few minutes" }, { status: 429 });
  }

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BYTES) {
    return NextResponse.json({ error: "File too large" }, { status: 413 });
  }

  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.byteLength === 0) {
    return NextResponse.json({ error: "Empty upload" }, { status: 400 });
  }
  if (bytes.byteLength > MAX_BYTES) {
    return NextResponse.json({ error: "File too large" }, { status: 413 });
  }

  const name = (req.headers.get("x-file-name") || "file").replace(/[^\w.\-]/g, "_").slice(0, 100);

  try {
    const client = await getStorageClient();
    const cid = await client.uploadFile(new Blob([bytes]), {});
    return NextResponse.json({ cid: cid.toString(), name });
  } catch (err) {
    // Keep storage and config details in the server log, not in the response.
    console.error("IPFS upload failed:", err);
    return NextResponse.json({ error: "Upload failed" }, { status: 502 });
  }
}
