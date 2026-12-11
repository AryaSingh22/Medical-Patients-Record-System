import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { ethers } from "ethers";
import { RegisteredWallets, registryLookup } from "../src/lib/server/registeredWallets.ts";

const patient = "0x" + "aa".repeat(20);
const stranger = "0x" + "bb".repeat(20);

test("a registered wallet is allowed and remembered, so the registry isn't asked again", async () => {
  let calls = 0;
  const wallets = new RegisteredWallets(async (a) => {
    calls++;
    return a === patient;
  }, 1000);
  assert.equal(await wallets.isRegistered(patient.toUpperCase().replace("0X", "0x"), 0), true);
  assert.equal(await wallets.isRegistered(patient, 500), true);
  assert.equal(calls, 1);
  assert.equal(await wallets.isRegistered(patient, 1000), true); // cache expired, asks again
  assert.equal(calls, 2);
});

test("an unregistered wallet is refused and checked again next time", async () => {
  let registeredNow = false;
  let calls = 0;
  const wallets = new RegisteredWallets(async () => {
    calls++;
    return registeredNow;
  });
  assert.equal(await wallets.isRegistered(stranger, 0), false);
  registeredNow = true; // they register on-chain
  assert.equal(await wallets.isRegistered(stranger, 1), true);
  assert.equal(calls, 2);
});

test("a registry error is passed on, not treated as a yes or a no", async () => {
  const wallets = new RegisteredWallets(async () => {
    throw new Error("rpc down");
  });
  await assert.rejects(wallets.isRegistered(patient, 0), /rpc down/);
});

test("registryLookup calls PatientRegistry.isRegistered over JSON-RPC", async () => {
  const iface = new ethers.Interface(["function isRegistered(address user) view returns (bool)"]);
  const registry = "0x" + "cc".repeat(20);
  const seen: string[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const parsed = JSON.parse(raw);
      const answer = (msg: { id: number; method: string; params: any[] }) => {
        if (msg.method === "eth_chainId") return { jsonrpc: "2.0", id: msg.id, result: "0x13882" };
        if (msg.method === "eth_call") {
          const [user] = iface.decodeFunctionData("isRegistered", msg.params[0].data);
          seen.push(`${msg.params[0].to.toLowerCase()} ${String(user).toLowerCase()}`);
          const result = iface.encodeFunctionResult("isRegistered", [String(user).toLowerCase() === patient]);
          return { jsonrpc: "2.0", id: msg.id, result };
        }
        return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no" } };
      };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(Array.isArray(parsed) ? parsed.map(answer) : answer(parsed)));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const { port } = server.address() as AddressInfo;
    const lookup = registryLookup(`http://127.0.0.1:${port}`, registry);
    assert.equal(await lookup(patient), true);
    assert.equal(await lookup(stranger), false);
    assert.deepEqual(seen, [`${registry} ${patient}`, `${registry} ${stranger}`]);
  } finally {
    server.close();
  }
});
