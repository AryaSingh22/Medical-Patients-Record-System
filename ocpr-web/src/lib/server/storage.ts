import * as Client from "@web3-storage/w3up-client";
import * as Signer from "@web3-storage/w3up-client/principal/ed25519";
import * as Delegation from "@ucanto/core/delegation";
import { StoreMemory } from "@web3-storage/w3up-client/stores/memory";

type W3Client = Awaited<ReturnType<typeof Client.create>>;

// w3up-client's own Proof.parse imports packages it doesn't declare (@ipld/car,
// multiformats/link) and breaks the Next.js build, so the delegation is decoded here.
// `w3 delegation create --base64` prints a multibase ("m" + base64) CID whose
// identity multihash holds the CAR archive. Older CLIs printed the CAR as plain base64.
function readVarint(bytes: Uint8Array, offset: number): [number, number] {
  let value = 0;
  let shift = 0;
  let i = offset;
  for (;;) {
    if (i >= bytes.length) throw new Error("Malformed W3_PROOF");
    const b = bytes[i++];
    value += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) return [value, i];
    shift += 7;
  }
}

function proofArchive(proof: string): Uint8Array {
  const trimmed = proof.trim();
  if (trimmed.startsWith("m")) {
    const cid = new Uint8Array(Buffer.from(trimmed.slice(1), "base64"));
    let [version, i] = readVarint(cid, 0);
    if (version === 1) {
      let codec: number;
      let hashCode: number;
      let length: number;
      [codec, i] = readVarint(cid, i);
      [hashCode, i] = readVarint(cid, i);
      [length, i] = readVarint(cid, i);
      if (codec === 0x0202 && hashCode === 0x00 && i + length === cid.length) {
        return cid.subarray(i);
      }
    }
  }
  return new Uint8Array(Buffer.from(trimmed, "base64"));
}

async function parseProof(proof: string) {
  const result = await Delegation.extract(proofArchive(proof));
  if (result.error) throw new Error("W3_PROOF is not a valid delegation");
  return result.ok;
}

let clientPromise: Promise<W3Client> | null = null;

// Builds a storage client from a server-side key and a UCAN delegation for the
// upload space. Neither value is ever sent to the browser.
//   W3_KEY:   private key made with `w3 key create`
//   W3_PROOF: delegation made with `w3 delegation create <did> --base64`
async function createClient(): Promise<W3Client> {
  const key = process.env.W3_KEY;
  const proof = process.env.W3_PROOF;
  if (!key || !proof) {
    throw new Error("Storage is not configured: set W3_KEY and W3_PROOF on the server");
  }
  const principal = Signer.parse(key);
  const client = await Client.create({ principal, store: new StoreMemory() });
  const space = await client.addSpace(await parseProof(proof));
  await client.setCurrentSpace(space.did());
  return client;
}

export function getStorageClient(): Promise<W3Client> {
  if (!clientPromise) {
    clientPromise = createClient().catch((err) => {
      clientPromise = null;
      throw err;
    });
  }
  return clientPromise;
}
