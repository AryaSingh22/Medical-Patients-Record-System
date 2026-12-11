"use client";

import { getSigner } from "@/lib/eth";
import { UPLOAD_AUTH_HEADER, UPLOAD_AUTH_MAX_AGE_MS, encodeUploadAuth, uploadAuthMessage } from "@/lib/uploadAuth";

// One upload signature per account per tab, renewed before the server would refuse it.
const authCache = new Map<string, { header: string; issuedAt: number }>();

async function uploadAuthHeader(): Promise<string> {
  const signer = await getSigner();
  const address = (await signer.getAddress()).toLowerCase();
  const cached = authCache.get(address);
  if (cached && Date.now() - cached.issuedAt < UPLOAD_AUTH_MAX_AGE_MS - 10 * 60 * 1000) return cached.header;
  const issuedAt = Date.now();
  const message = uploadAuthMessage(address, issuedAt);
  const header = encodeUploadAuth(message, await signer.signMessage(message));
  authCache.set(address, { header, issuedAt });
  return header;
}

// Uploads go through this app's /api/ipfs route, which holds the storage
// credentials on the server. Encrypt before calling this: IPFS content is public.
export async function uploadBytes(name: string, bytes: Uint8Array): Promise<string> {
  const res = await fetch("/api/ipfs", {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "x-file-name": name,
      [UPLOAD_AUTH_HEADER]: await uploadAuthHeader(),
    },
    body: new Uint8Array(bytes),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || typeof body.cid !== "string") {
    throw new Error(body.error || `Upload failed (${res.status})`);
  }
  return body.cid;
}

export async function uploadJSON(name: string, obj: unknown): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify(obj));
  return uploadBytes(name, data);
}

export async function fetchCid(cid: string): Promise<Uint8Array> {
  const res = await fetch(`https://w3s.link/ipfs/${cid}`);
  if (!res.ok) throw new Error(`Failed to fetch CID ${cid}`);
  return new Uint8Array(await res.arrayBuffer());
}
