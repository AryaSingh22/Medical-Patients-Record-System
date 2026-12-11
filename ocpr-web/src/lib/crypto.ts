"use client";
import { sha256 } from "js-sha256";

// Record encryption lives in recordCrypto.ts (pure crypto) and recordAccess.ts (wallet, IPFS, contracts).

// Returns a bytes32-like 0x-prefixed hex string for input string.
export function hash32(input: string): `0x${string}` {
  const h = sha256.create();
  h.update(input);
  return (`0x${h.hex()}`) as `0x${string}`;
}

// Returns sha256 digest as 0x-prefixed hex for raw bytes
export function sha256Hex(bytes: Uint8Array): `0x${string}` {
  const h = sha256.create();
  h.update(bytes);
  return (`0x${h.hex()}`) as `0x${string}`;
}
