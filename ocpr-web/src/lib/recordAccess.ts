"use client";
// Wires the encryption in recordCrypto.ts to the wallet, IPFS and the contracts.
import { ethers } from "ethers";
import type { Contracts } from "@/lib/contracts";
import { getSigner } from "@/lib/eth";
import { fetchCid, uploadBytes } from "@/lib/ipfs";
import { sha256Hex, hash32 } from "@/lib/crypto";
import {
  KEY_DERIVATION_MESSAGE,
  type EncryptionKeyPair,
  type Keyring,
  deriveKeyPairFromSignature,
  encryptRecord,
  decryptRecord,
  isEncryptedRecord,
  wrapKey,
  unwrapKey,
  emptyKeyring,
  parseKeyring,
  serializeKeyring,
  rewrapKeyring,
  upsertShare,
  removeShare,
  isValidPublicKey,
} from "@/lib/recordCrypto";

export const TREAT_ROLE = ethers.id("TREAT");

type Ready = { [K in keyof Contracts]: ethers.Contract };

function need(contracts: Contracts | null): Ready {
  if (!contracts?.patientRegistry || !contracts.recordManager || !contracts.accessManager || !contracts.keyManager) {
    throw new Error("Contracts not available or wrong network");
  }
  return contracts as Ready;
}

// The key pair is kept in memory only, for the open tab.
const keyCache = new Map<string, EncryptionKeyPair>();

/** Ask the wallet to sign the key message (once per tab) and derive this account's encryption key pair. */
export async function getMyKeyPair(): Promise<{ address: string; keyPair: EncryptionKeyPair }> {
  const signer = await getSigner();
  const address = (await signer.getAddress()).toLowerCase();
  let keyPair = keyCache.get(address);
  if (!keyPair) {
    const signature = await signer.signMessage(KEY_DERIVATION_MESSAGE);
    keyPair = await deriveKeyPairFromSignature(signature);
    keyCache.set(address, keyPair);
  }
  return { address, keyPair };
}

async function loadKeyring(c: Ready, patientId: bigint, reader: string): Promise<Keyring> {
  const pointer: string = await c.keyManager.getKeyPointer(patientId, reader);
  // An empty pointer means nothing was shared yet. A pointer we cannot fetch is an error:
  // starting from an empty keyring there would drop keys.
  if (!pointer) return emptyKeyring();
  return parseKeyring(await fetchCid(pointer));
}

async function saveKeyring(c: Ready, patientId: bigint, reader: string, keyring: Keyring): Promise<string> {
  const cid = await uploadBytes("keyring.json", serializeKeyring(keyring));
  const tx = await c.keyManager.setKeyPointer(patientId, reader, cid);
  await tx.wait?.();
  return cid;
}

async function myPatientId(c: Ready, address: string): Promise<bigint> {
  const patient = await c.patientRegistry.getPatient(address);
  return BigInt(patient.patientId);
}

export type CreatedRecord = { recordId: bigint | null; cid: string; sharedWith: number; shareErrors: string[] };

/**
 * Encrypt a record in the browser, upload only the ciphertext, and give the record key
 * to the patient and to every doctor the patient has shared with.
 */
export async function createEncryptedRecord(contracts: Contracts | null, text: string): Promise<CreatedRecord> {
  const c = need(contracts);
  const { address, keyPair } = await getMyKeyPair();
  const patientId = await myPatientId(c, address);

  const { blob, key } = await encryptRecord(new TextEncoder().encode(text));
  const cid = await uploadBytes("record.bin", blob);

  // Save the patient's own copy of the key before the record exists on-chain,
  // so a failure later can never leave a record nobody can open.
  const own = await loadKeyring(c, patientId, address);
  own.entries[cid] = await wrapKey(key, keyPair.publicKey);
  await saveKeyring(c, patientId, address, own);

  const tx = await c.recordManager.createRecord(patientId, cid, sha256Hex(blob), hash32("text/plain"));
  const receipt = await tx.wait?.();
  let recordId: bigint | null = null;
  for (const log of receipt?.logs ?? []) {
    try {
      const parsed = c.recordManager.interface.parseLog(log);
      if (parsed?.name === "RecordCreated") recordId = BigInt(parsed.args.recordId);
    } catch {}
  }

  let sharedWith = 0;
  const shareErrors: string[] = [];
  for (const share of own.shares ?? []) {
    try {
      const ring = await loadKeyring(c, patientId, share.address);
      ring.entries[cid] = await wrapKey(key, share.publicKey);
      await saveKeyring(c, patientId, share.address, ring);
      sharedWith++;
    } catch (e) {
      shareErrors.push(`${share.address}: ${(e as Error).message}`);
    }
  }
  return { recordId, cid, sharedWith, shareErrors };
}

/** Let a doctor read all of this patient's records: grant on-chain access and give them every record key. */
export async function shareWithDoctor(
  contracts: Contracts | null,
  doctorAddress: string,
  doctorPublicKey: string,
  days: number
): Promise<void> {
  const c = need(contracts);
  if (!ethers.isAddress(doctorAddress)) throw new Error("Enter the doctor's wallet address");
  if (!isValidPublicKey(doctorPublicKey)) throw new Error("Enter the doctor's sharing key (shown on their Clinician page)");
  if (!(days > 0)) throw new Error("Enter how many days the access should last");
  const doctor = ethers.getAddress(doctorAddress);
  const { address, keyPair } = await getMyKeyPair();
  if (doctor.toLowerCase() === address) throw new Error("That is your own address");
  const patientId = await myPatientId(c, address);

  const own = await loadKeyring(c, patientId, address);
  await saveKeyring(c, patientId, doctor, await rewrapKeyring(own, keyPair.privateKey, doctorPublicKey));

  const expiry = BigInt(Math.floor(Date.now() / 1000) + Math.round(days * 86400));
  const tx = await c.accessManager.grant(patientId, doctor, TREAT_ROLE, expiry);
  await tx.wait?.();

  await saveKeyring(c, patientId, address, upsertShare(own, { address: doctor, publicKey: doctorPublicKey }));
}

/**
 * Stop sharing with a doctor: revoke access, clear their keyring pointer and stop giving
 * them keys for new records. Anything they already downloaded cannot be taken back.
 */
export async function stopSharing(contracts: Contracts | null, doctorAddress: string): Promise<void> {
  const c = need(contracts);
  if (!ethers.isAddress(doctorAddress)) throw new Error("Enter the doctor's wallet address");
  const doctor = ethers.getAddress(doctorAddress);
  const { address } = await getMyKeyPair();
  const patientId = await myPatientId(c, address);

  const tx = await c.accessManager.revoke(patientId, doctor, TREAT_ROLE);
  await tx.wait?.();
  const clear = await c.keyManager.setKeyPointer(patientId, doctor, "");
  await clear.wait?.();
  const own = await loadKeyring(c, patientId, address);
  await saveKeyring(c, patientId, address, removeShare(own, doctor));
}

export type ReadRecord = { text: string; cid: string; patientId: bigint; encrypted: boolean };

/** Read a record as the patient or as a doctor it was shared with. */
export async function readRecord(contracts: Contracts | null, recordId: bigint): Promise<ReadRecord> {
  const c = need(contracts);
  const { address, keyPair } = await getMyKeyPair();
  // getRecord reverts unless the caller is the patient or holds an unexpired TREAT grant.
  const rec = await c.recordManager.getRecord(recordId);
  const cid: string = rec.cid;
  const patientId = BigInt(rec.patientId);

  const blob = await fetchCid(cid);
  if (sha256Hex(blob).toLowerCase() !== String(rec.sha256sum).toLowerCase()) {
    throw new Error("The file on IPFS does not match the hash recorded on-chain");
  }
  if (!isEncryptedRecord(blob)) {
    // Uploaded before encryption was turned on: it is readable by anyone with the CID.
    return { text: new TextDecoder().decode(blob), cid, patientId, encrypted: false };
  }
  const ring = await loadKeyring(c, patientId, address);
  const wrapped = ring.entries[cid];
  if (!wrapped) throw new Error("The patient has not shared this record's key with you yet");
  const key = await unwrapKey(wrapped, keyPair.privateKey);
  const plain = await decryptRecord(blob, key);
  return { text: new TextDecoder().decode(plain), cid, patientId, encrypted: true };
}
