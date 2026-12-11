import { test } from "node:test";
import assert from "node:assert/strict";
import { ethers } from "ethers";
import {
  RateLimiter,
  UPLOAD_AUTH_MAX_AGE_MS,
  encodeUploadAuth,
  uploadAuthMessage,
  verifyUploadAuth,
} from "../src/lib/uploadAuth.ts";

const wallet = new ethers.Wallet("0x" + "11".repeat(32));
const other = new ethers.Wallet("0x" + "22".repeat(32));
const now = Date.parse("2026-12-11T12:00:00.000Z");

async function header(signer = wallet, address = wallet.address, issuedAt = now) {
  const message = uploadAuthMessage(address, issuedAt);
  return encodeUploadAuth(message, await signer.signMessage(message));
}

test("a fresh signature from the named address is accepted", async () => {
  const result = verifyUploadAuth(await header(), now + 1000);
  assert.deepEqual(result, { ok: true, address: wallet.address.toLowerCase() });
});

test("a missing or garbled header is refused", () => {
  assert.equal(verifyUploadAuth(null, now).ok, false);
  assert.equal(verifyUploadAuth("not base64 !!", now).ok, false);
  assert.equal(verifyUploadAuth(btoa("{}"), now).ok, false);
  assert.equal(verifyUploadAuth(btoa(JSON.stringify({ message: "hello", signature: "0x00" })), now).ok, false);
});

test("a signature by someone else for this address is refused", async () => {
  const result = verifyUploadAuth(await header(other, wallet.address), now);
  assert.deepEqual(result, { ok: false, error: "Invalid upload signature" });
});

test("a tampered message is refused", async () => {
  const message = uploadAuthMessage(wallet.address, now);
  const signature = await wallet.signMessage(message);
  const tampered = encodeUploadAuth(uploadAuthMessage(wallet.address, now + 60_000), signature);
  assert.equal(verifyUploadAuth(tampered, now).ok, false);
});

test("an old signature, or one dated in the future, is refused", async () => {
  const h = await header();
  assert.deepEqual(verifyUploadAuth(h, now + UPLOAD_AUTH_MAX_AGE_MS + 1), { ok: false, error: "Upload signature expired" });
  const future = await header(wallet, wallet.address, now + 60 * 60 * 1000);
  assert.deepEqual(verifyUploadAuth(future, now), { ok: false, error: "Upload signature expired" });
});

test("the rate limiter allows the limit, then refuses until the window passes", () => {
  const limiter = new RateLimiter(3, 1000);
  assert.equal(limiter.allow("a", 0), true);
  assert.equal(limiter.allow("a", 10), true);
  assert.equal(limiter.allow("a", 20), true);
  assert.equal(limiter.allow("a", 30), false);
  assert.equal(limiter.allow("b", 30), true);
  assert.equal(limiter.allow("a", 1000), true);
});
