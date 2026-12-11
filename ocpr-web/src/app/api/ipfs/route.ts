import { NextResponse } from "next/server";
import { ethers } from "ethers";
import addresses from "@/lib/addresses.json";
import { RegisteredWallets, registryLookup } from "@/lib/server/registeredWallets";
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

// Uploads are only for wallets registered in PatientRegistry (same address the app uses).
const registryAddress =
  process.env.PATIENT_REGISTRY_ADDRESS || addresses.PatientRegistry || process.env.NEXT_PUBLIC_PATIENT_REGISTRY || "";
const rpcUrl =
  process.env.AMOY_RPC_URL || process.env.NEXT_PUBLIC_AMOY_RPC_URL || "https://rpc-amoy.polygon.technology";
const registered = ethers.isAddress(registryAddress)
  ? new RegisteredWallets(registryLookup(rpcUrl, registryAddress))
  : null;

function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
}

// Uploads the request body to IPFS and returns its CID. The browser sends
// already-encrypted bytes; the storage credentials stay on the server.
// Each request must carry a signature from a wallet registered as a patient, so the app's
// storage space can't be used by anyone who finds the endpoint.
export async function POST(req: Request) {
  const auth = verifyUploadAuth(req.headers.get(UPLOAD_AUTH_HEADER));
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: 401 });
  }
  const tooMany = () =>
    NextResponse.json({ error: "Too many uploads, try again in a few minutes" }, { status: 429 });
  if (!(await perIp.allow(clientIp(req)))) return tooMany();

  if (!registered) {
    console.error("Uploads refused: PatientRegistry address is not configured");
    return NextResponse.json({ error: "Uploads are not available right now" }, { status: 503 });
  }
  let isPatient: boolean;
  try {
    isPatient = await registered.isRegistered(auth.address);
  } catch (err) {
    console.error("Could not read PatientRegistry:", err);
    return NextResponse.json({ error: "Could not check your registration, try again shortly" }, { status: 503 });
  }
  if (!isPatient) {
    return NextResponse.json({ error: "Register as a patient before uploading" }, { status: 403 });
  }

  if (!(await perAddress.allow(auth.address))) return tooMany();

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
