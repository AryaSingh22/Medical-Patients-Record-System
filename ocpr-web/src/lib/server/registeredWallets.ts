// Only wallets registered as patients may use the app's storage space. Every upload the app
// makes (an encrypted record and the keyrings that share it) comes from the patient's own
// wallet, after registration, so this costs real users nothing.
import { ethers } from "ethers";

type Lookup = (address: string) => Promise<boolean>;

const REGISTRY_ABI = ["function isRegistered(address user) view returns (bool)"];

/** Reads PatientRegistry.isRegistered over JSON-RPC. */
export function registryLookup(rpcUrl: string, registryAddress: string): Lookup {
  const provider = new ethers.JsonRpcProvider(rpcUrl, undefined, { staticNetwork: true });
  const registry = new ethers.Contract(registryAddress, REGISTRY_ABI, provider);
  return async (address) => Boolean(await registry.isRegistered(address));
}

/**
 * Wraps a lookup with a cache of wallets already found registered. Registration can't be
 * undone in PatientRegistry, so a yes is kept for a while; a no is checked again each time,
 * so a patient who has just registered can upload straight away.
 */
export class RegisteredWallets {
  private readonly lookup: Lookup;
  private readonly ttlMs: number;
  private readonly known = new Map<string, number>();

  constructor(lookup: Lookup, ttlMs = 60 * 60 * 1000) {
    this.lookup = lookup;
    this.ttlMs = ttlMs;
  }

  /** Throws if the registry can't be read. */
  async isRegistered(address: string, nowMs = Date.now()): Promise<boolean> {
    const key = address.toLowerCase();
    const seen = this.known.get(key);
    if (seen !== undefined && nowMs - seen < this.ttlMs) return true;
    const ok = await this.lookup(key);
    if (ok) {
      if (this.known.size > 10_000) this.known.clear();
      this.known.set(key, nowMs);
    } else {
      this.known.delete(key);
    }
    return ok;
  }
}
