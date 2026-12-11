import { NextResponse } from "next/server";
import { getStorageClient } from "@/lib/server/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 10 * 1024 * 1024;

// Uploads the request body to IPFS and returns its CID. The browser sends
// already-encrypted bytes; the storage credentials stay on the server.
export async function POST(req: Request) {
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
    const message = err instanceof Error ? err.message : "Upload failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
