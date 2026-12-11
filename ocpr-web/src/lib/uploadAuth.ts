// Shared by the browser and the /api/ipfs route. The browser signs one short message
// per tab; the route checks it before spending the app's storage space on an upload.
import { ethers } from "ethers";

export const UPLOAD_AUTH_HEADER = "x-upload-auth";
export const UPLOAD_AUTH_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

const PREFIX = "OCPR storage upload\nAddress: ";

export function uploadAuthMessage(address: string, issuedAtMs: number): string {
  return `${PREFIX}${address.toLowerCase()}\nIssued at: ${new Date(issuedAtMs).toISOString()}`;
}

export function encodeUploadAuth(message: string, signature: string): string {
  // The message and signature are plain ASCII, so btoa works in the browser and in Node.
  return btoa(JSON.stringify({ message, signature }));
}

export type UploadAuthResult = { ok: true; address: string } | { ok: false; error: string };

/** Checks the header value and returns the signing address if the signature is valid and fresh. */
export function verifyUploadAuth(header: string | null, nowMs = Date.now()): UploadAuthResult {
  if (!header) return { ok: false, error: "Missing upload signature" };
  let parsed: { message?: unknown; signature?: unknown };
  try {
    parsed = JSON.parse(atob(header));
  } catch {
    return { ok: false, error: "Malformed upload signature" };
  }
  const { message, signature } = parsed;
  if (typeof message !== "string" || typeof signature !== "string" || message.length > 300) {
    return { ok: false, error: "Malformed upload signature" };
  }
  const match = /^OCPR storage upload\nAddress: (0x[0-9a-f]{40})\nIssued at: (\S+)$/.exec(message);
  if (!match) return { ok: false, error: "Malformed upload signature" };
  const [, address, issued] = match;
  const issuedAt = Date.parse(issued);
  if (!Number.isFinite(issuedAt) || new Date(issuedAt).toISOString() !== issued) {
    return { ok: false, error: "Malformed upload signature" };
  }
  if (issuedAt > nowMs + CLOCK_SKEW_MS || nowMs - issuedAt > UPLOAD_AUTH_MAX_AGE_MS) {
    return { ok: false, error: "Upload signature expired" };
  }
  let signer: string;
  try {
    signer = ethers.verifyMessage(message, signature).toLowerCase();
  } catch {
    return { ok: false, error: "Invalid upload signature" };
  }
  if (signer !== address) return { ok: false, error: "Invalid upload signature" };
  return { ok: true, address };
}

/** Fixed-window counter kept in memory, per key (an address or an IP). */
export class RateLimiter {
  private hits = new Map<string, { start: number; count: number }>();
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  allow(key: string, nowMs = Date.now()): boolean {
    const entry = this.hits.get(key);
    if (!entry || nowMs - entry.start >= this.windowMs) {
      if (this.hits.size > 10_000) this.prune(nowMs);
      this.hits.set(key, { start: nowMs, count: 1 });
      return true;
    }
    if (entry.count >= this.limit) return false;
    entry.count++;
    return true;
  }

  private prune(nowMs: number) {
    for (const [k, v] of this.hits) if (nowMs - v.start >= this.windowMs) this.hits.delete(k);
  }
}
