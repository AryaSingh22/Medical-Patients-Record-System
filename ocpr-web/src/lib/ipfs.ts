"use client";

// Uploads go through this app's /api/ipfs route, which holds the storage
// credentials on the server. Encrypt before calling this: IPFS content is public.
export async function uploadBytes(name: string, bytes: Uint8Array): Promise<string> {
  const res = await fetch("/api/ipfs", {
    method: "POST",
    headers: { "content-type": "application/octet-stream", "x-file-name": name },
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
