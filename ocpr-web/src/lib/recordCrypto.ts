// Client-side encryption for medical records.
//
// How it works:
// - Every record gets its own random 256-bit AES-GCM key. The record is
//   encrypted in the browser and only the ciphertext is uploaded to IPFS.
// - Each person who may read records (the patient and every doctor they share
//   with) has an encryption key pair. It is derived from a wallet signature
//   over KEY_DERIVATION_MESSAGE, so nothing extra has to be stored: signing
//   the same message with the same wallet gives the same key again.
// - Record keys are wrapped (encrypted) for each reader with ECIES:
//   ephemeral secp256k1 ECDH -> HKDF-SHA256 -> AES-256-GCM.
// - The wrapped keys for one reader live in a "keyring" JSON file on IPFS.
//   KeyManager.setKeyPointer(patientId, reader, keyringCid) points at it.
//
// This file has no React, Next or path-alias imports so it can be tested
// directly with `node --test`.
import * as secp from "@noble/secp256k1";

export const KEY_DERIVATION_MESSAGE =
  "OCPR encryption key v1\n\n" +
  "Signing this message unlocks the key that encrypts and decrypts your medical records. " +
  "It does not send a transaction or cost anything. Only sign it on the OCPR app.";

const MAGIC = new Uint8Array([0x4f, 0x43, 0x50, 0x52]); // "OCPR"
const FORMAT_VERSION = 1;
const IV_LENGTH = 12;
const HEADER_LENGTH = MAGIC.length + 1 + IV_LENGTH;
const WRAP_INFO = new TextEncoder().encode("ocpr-key-wrap-v1");
const DERIVE_INFO = new TextEncoder().encode("ocpr-encryption-key-v1");

export type EncryptionKeyPair = {
  privateKey: Uint8Array;
  /** Compressed secp256k1 public key, 0x-prefixed hex. This is what doctors share with patients. */
  publicKey: string;
};

export type WrappedKey = {
  /** Ephemeral public key (compressed, hex). */
  epk: string;
  iv: string;
  ct: string;
};

export type Share = { address: string; publicKey: string };

export type Keyring = {
  v: 1;
  /** Record CID -> record key wrapped for this keyring's reader. */
  entries: Record<string, WrappedKey>;
  /** Only used in the patient's own keyring: the doctors records are shared with. */
  shares?: Share[];
};

// ---------- small helpers ----------

export function toHex(bytes: Uint8Array): string {
  return "0x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) throw new Error("Invalid hex string");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(n));
}

async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, bits: number): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey("raw", new Uint8Array(ikm), "HKDF", false, ["deriveBits"]);
  const out = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(salt), info: new Uint8Array(info) },
    base,
    bits
  );
  return new Uint8Array(out);
}

async function aesKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== 32) throw new Error("AES key must be 32 bytes");
  return crypto.subtle.importKey("raw", new Uint8Array(raw), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

// ---------- reader key pairs ----------

/** Derive a reader's encryption key pair from their wallet's signature over KEY_DERIVATION_MESSAGE. */
export async function deriveKeyPairFromSignature(signatureHex: string): Promise<EncryptionKeyPair> {
  const sig = fromHex(signatureHex);
  if (sig.length < 64) throw new Error("Signature is too short");
  const material = await hkdf(sig, new Uint8Array(0), DERIVE_INFO, 384); // 48 bytes for hashToPrivateKey
  const privateKey = secp.etc.hashToPrivateKey(material);
  return { privateKey, publicKey: toHex(secp.getPublicKey(privateKey, true)) };
}

export function isValidPublicKey(hex: string): boolean {
  try {
    const bytes = fromHex(hex.trim());
    if (bytes.length !== 33 && bytes.length !== 65) return false;
    secp.ProjectivePoint.fromHex(bytes);
    return true;
  } catch {
    return false;
  }
}

// ---------- record encryption ----------

/** Encrypt a record with a fresh random key. Upload `blob`; keep `key` only in wrapped form. */
export async function encryptRecord(plain: Uint8Array): Promise<{ blob: Uint8Array; key: Uint8Array }> {
  const key = randomBytes(32);
  const iv = randomBytes(IV_LENGTH);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(key), new Uint8Array(plain)));
  const blob = new Uint8Array(HEADER_LENGTH + ct.length);
  blob.set(MAGIC, 0);
  blob[MAGIC.length] = FORMAT_VERSION;
  blob.set(iv, MAGIC.length + 1);
  blob.set(ct, HEADER_LENGTH);
  return { blob, key };
}

/** True if the bytes look like a record written by encryptRecord (older records were uploaded as plain text). */
export function isEncryptedRecord(blob: Uint8Array): boolean {
  return blob.length > HEADER_LENGTH && MAGIC.every((b, i) => blob[i] === b) && blob[MAGIC.length] === FORMAT_VERSION;
}

export async function decryptRecord(blob: Uint8Array, key: Uint8Array): Promise<Uint8Array> {
  if (!isEncryptedRecord(blob)) throw new Error("Not an encrypted OCPR record");
  const iv = blob.slice(MAGIC.length + 1, HEADER_LENGTH);
  const ct = blob.slice(HEADER_LENGTH);
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await aesKey(key), ct));
  } catch {
    throw new Error("Could not decrypt the record: wrong key or the file was changed");
  }
}

// ---------- key wrapping (ECIES) ----------

async function wrapCipherKey(shared: Uint8Array, epk: Uint8Array): Promise<CryptoKey> {
  // Use the x-coordinate of the shared point, salted with the ephemeral public key.
  return aesKey(await hkdf(shared.subarray(1), epk, WRAP_INFO, 256));
}

export async function wrapKey(recordKey: Uint8Array, recipientPublicKey: string): Promise<WrappedKey> {
  if (!isValidPublicKey(recipientPublicKey)) throw new Error("Invalid encryption public key");
  const ephPriv = secp.utils.randomPrivateKey();
  const epk = secp.getPublicKey(ephPriv, true);
  const shared = secp.getSharedSecret(ephPriv, fromHex(recipientPublicKey.trim()), true);
  const iv = randomBytes(IV_LENGTH);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await wrapCipherKey(shared, epk), new Uint8Array(recordKey));
  return { epk: toHex(epk), iv: toHex(iv), ct: toHex(new Uint8Array(ct)) };
}

export async function unwrapKey(wrapped: WrappedKey, privateKey: Uint8Array): Promise<Uint8Array> {
  const epk = fromHex(wrapped.epk);
  const shared = secp.getSharedSecret(privateKey, epk, true);
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(fromHex(wrapped.iv)) },
      await wrapCipherKey(shared, epk),
      new Uint8Array(fromHex(wrapped.ct))
    );
    return new Uint8Array(plain);
  } catch {
    throw new Error("This record key was not shared with your encryption key");
  }
}

// ---------- keyrings ----------

export function emptyKeyring(): Keyring {
  return { v: 1, entries: {} };
}

export function serializeKeyring(k: Keyring): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(k));
}

function isWrappedKey(x: unknown): x is WrappedKey {
  const w = x as WrappedKey;
  return !!w && typeof w.epk === "string" && typeof w.iv === "string" && typeof w.ct === "string";
}

export function parseKeyring(bytes: Uint8Array): Keyring {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error("Keyring is not valid JSON");
  }
  const k = raw as Keyring;
  if (!k || k.v !== 1 || typeof k.entries !== "object" || k.entries === null) throw new Error("Unsupported keyring format");
  const entries: Record<string, WrappedKey> = {};
  for (const [cid, w] of Object.entries(k.entries)) {
    if (isWrappedKey(w)) entries[cid] = { epk: w.epk, iv: w.iv, ct: w.ct };
  }
  const shares = Array.isArray(k.shares)
    ? k.shares.filter((s) => s && typeof s.address === "string" && typeof s.publicKey === "string")
    : undefined;
  return shares ? { v: 1, entries, shares } : { v: 1, entries };
}

/** Wrap every key in `source` (readable with `ownerPrivateKey`) for another reader. */
export async function rewrapKeyring(source: Keyring, ownerPrivateKey: Uint8Array, recipientPublicKey: string): Promise<Keyring> {
  const out = emptyKeyring();
  for (const [cid, wrapped] of Object.entries(source.entries)) {
    const key = await unwrapKey(wrapped, ownerPrivateKey);
    out.entries[cid] = await wrapKey(key, recipientPublicKey);
  }
  return out;
}

export function upsertShare(k: Keyring, share: Share): Keyring {
  const others = (k.shares ?? []).filter((s) => s.address.toLowerCase() !== share.address.toLowerCase());
  return { ...k, shares: [...others, { address: share.address, publicKey: share.publicKey.trim() }] };
}

export function removeShare(k: Keyring, address: string): Keyring {
  return { ...k, shares: (k.shares ?? []).filter((s) => s.address.toLowerCase() !== address.toLowerCase()) };
}
