import { test } from "node:test";
import assert from "node:assert/strict";
import * as secp from "@noble/secp256k1";
import {
  deriveKeyPairFromSignature,
  encryptRecord,
  decryptRecord,
  isEncryptedRecord,
  wrapKey,
  unwrapKey,
  emptyKeyring,
  serializeKeyring,
  parseKeyring,
  rewrapKeyring,
  upsertShare,
  removeShare,
  isValidPublicKey,
  toHex,
} from "../src/lib/recordCrypto.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function fakeSignature(seed: number): string {
  return toHex(new Uint8Array(65).map((_, i) => (i * 7 + seed) & 0xff));
}

test("the same signature always gives the same key pair, different ones differ", async () => {
  const a1 = await deriveKeyPairFromSignature(fakeSignature(1));
  const a2 = await deriveKeyPairFromSignature(fakeSignature(1));
  const b = await deriveKeyPairFromSignature(fakeSignature(2));
  assert.equal(a1.publicKey, a2.publicKey);
  assert.deepEqual(a1.privateKey, a2.privateKey);
  assert.notEqual(a1.publicKey, b.publicKey);
  assert.equal(toHex(secp.getPublicKey(a1.privateKey, true)), a1.publicKey);
  assert.ok(isValidPublicKey(a1.publicKey));
});

test("a record round-trips and the uploaded bytes do not contain the plain text", async () => {
  const text = "Diagnosis: seasonal allergies. Prescribed cetirizine 10mg.";
  const { blob, key } = await encryptRecord(enc.encode(text));
  assert.ok(isEncryptedRecord(blob));
  assert.ok(!dec.decode(blob).includes("cetirizine"));
  assert.equal(dec.decode(await decryptRecord(blob, key)), text);
});

test("two encryptions of the same record use different keys and ciphertexts", async () => {
  const a = await encryptRecord(enc.encode("same"));
  const b = await encryptRecord(enc.encode("same"));
  assert.notDeepEqual(a.key, b.key);
  assert.notDeepEqual(a.blob, b.blob);
});

test("decryption fails with the wrong key or a changed file", async () => {
  const { blob, key } = await encryptRecord(enc.encode("secret"));
  const other = await encryptRecord(enc.encode("x"));
  await assert.rejects(decryptRecord(blob, other.key), /wrong key or the file was changed/);
  const tampered = blob.slice();
  tampered[tampered.length - 1] ^= 1;
  await assert.rejects(decryptRecord(tampered, key), /wrong key or the file was changed/);
});

test("plain-text legacy records are recognised as not encrypted", async () => {
  const legacy = enc.encode("old record uploaded before encryption");
  assert.equal(isEncryptedRecord(legacy), false);
  await assert.rejects(decryptRecord(legacy, new Uint8Array(32)), /Not an encrypted OCPR record/);
});

test("only the intended reader can unwrap a record key", async () => {
  const patient = await deriveKeyPairFromSignature(fakeSignature(10));
  const stranger = await deriveKeyPairFromSignature(fakeSignature(11));
  const { key } = await encryptRecord(enc.encode("r"));
  const wrapped = await wrapKey(key, patient.publicKey);
  assert.deepEqual(await unwrapKey(wrapped, patient.privateKey), key);
  await assert.rejects(unwrapKey(wrapped, stranger.privateKey), /not shared with your encryption key/);
});

test("wrapKey rejects a malformed public key", async () => {
  assert.equal(isValidPublicKey("0x1234"), false);
  await assert.rejects(wrapKey(new Uint8Array(32), "0x1234"), /Invalid encryption public key/);
});

test("sharing: the patient re-wraps their keyring for a doctor, who can then read every record", async () => {
  const patient = await deriveKeyPairFromSignature(fakeSignature(20));
  const doctor = await deriveKeyPairFromSignature(fakeSignature(21));
  const otherDoctor = await deriveKeyPairFromSignature(fakeSignature(22));

  const r1 = await encryptRecord(enc.encode("record one"));
  const r2 = await encryptRecord(enc.encode("record two"));
  let own = emptyKeyring();
  own.entries["bafyOne"] = await wrapKey(r1.key, patient.publicKey);
  own.entries["bafyTwo"] = await wrapKey(r2.key, patient.publicKey);

  // Keyrings travel through IPFS as JSON.
  own = parseKeyring(serializeKeyring(own));
  const forDoctor = parseKeyring(serializeKeyring(await rewrapKeyring(own, patient.privateKey, doctor.publicKey)));

  const k1 = await unwrapKey(forDoctor.entries["bafyOne"], doctor.privateKey);
  const k2 = await unwrapKey(forDoctor.entries["bafyTwo"], doctor.privateKey);
  assert.equal(dec.decode(await decryptRecord(r1.blob, k1)), "record one");
  assert.equal(dec.decode(await decryptRecord(r2.blob, k2)), "record two");
  await assert.rejects(unwrapKey(forDoctor.entries["bafyOne"], otherDoctor.privateKey));
});

test("share list: add, replace and remove doctors (addresses compared case-insensitively)", () => {
  let k = emptyKeyring();
  k = upsertShare(k, { address: "0xAbC0000000000000000000000000000000000001", publicKey: "0x02aa" });
  k = upsertShare(k, { address: "0xabc0000000000000000000000000000000000001", publicKey: "0x02bb" });
  assert.equal(k.shares?.length, 1);
  assert.equal(k.shares?.[0].publicKey, "0x02bb");
  k = removeShare(k, "0xABC0000000000000000000000000000000000001");
  assert.equal(k.shares?.length, 0);
});

test("parseKeyring rejects junk and drops malformed entries", () => {
  assert.throws(() => parseKeyring(enc.encode("not json")), /not valid JSON/);
  assert.throws(() => parseKeyring(enc.encode(JSON.stringify({ v: 2, entries: {} }))), /Unsupported keyring format/);
  const k = parseKeyring(
    enc.encode(JSON.stringify({ v: 1, entries: { good: { epk: "0x02", iv: "0x00", ct: "0x00" }, bad: { epk: 5 } } }))
  );
  assert.deepEqual(Object.keys(k.entries), ["good"]);
});
