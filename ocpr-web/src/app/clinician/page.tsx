"use client";
import React, { useMemo, useState } from "react";
import { useContracts } from "@/hooks/useContracts";
import { getMyKeyPair, readRecord } from "@/lib/recordAccess";

export default function ClinicianPortal() {
  const { contracts, chainId } = useContracts();
  const [recordIdInput, setRecordIdInput] = useState("");
  const [status, setStatus] = useState<string>("");
  const [content, setContent] = useState<string | null>(null);
  const [legacy, setLegacy] = useState(false);
  const [paused, setPaused] = useState<boolean>(false);
  const [sharingKey, setSharingKey] = useState<string | null>(null);
  const canUse = useMemo(() => Boolean(contracts && chainId === 80002), [contracts, chainId]);

  async function showSharingKey() {
    try {
      const { keyPair } = await getMyKeyPair();
      setSharingKey(keyPair.publicKey);
    } catch (e) {
      setStatus((e as Error).message);
    }
  }

  async function viewRecord() {
    setStatus("");
    setContent(null);
    setLegacy(false);
    setPaused(false);
    try {
      if (!recordIdInput) return setStatus("Enter recordId");
      const rec = await readRecord(contracts, BigInt(recordIdInput));
      setContent(rec.text);
      setLegacy(!rec.encrypted);
      setStatus(`Record ${recordIdInput} of patient ${rec.patientId.toString()} (CID ${rec.cid})`);
    } catch (e) {
      const msg = (e as Error).message || String(e);
      if (msg.includes("Pausable: paused") || msg.includes("EnforcedPause")) {
        setPaused(true);
      }
      if (msg.includes("NotPatientOwner") || msg.includes("NoRecord")) {
        return setStatus("No access to this record: it does not exist, the patient has not shared it with you, or the access expired.");
      }
      setStatus(msg);
    }
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <h1>Clinician Portal</h1>
      {paused && (
        <div style={{ background: "#fff5cc", border: "1px solid #ffe58f", padding: 12 }}>
          <b>Maintenance:</b> The system is temporarily paused. Please try again later.
        </div>
      )}
      {!canUse ? (
        <div>Please connect wallet and switch to Polygon Amoy.</div>
      ) : (
        <>
          <section style={{ padding: 12, border: "1px solid #eee", display: "grid", gap: 8, maxWidth: 640 }}>
            <h3>Your sharing key</h3>
            <p>
              Patients need this key, with your wallet address, to share their encrypted records with you. Your wallet
              asks you to sign a message to create it; the same wallet always gives the same key.
            </p>
            <button onClick={showSharingKey}>Show my sharing key</button>
            {sharingKey && <code style={{ wordBreak: "break-all" }}>{sharingKey}</code>}
          </section>
          <section style={{ padding: 12, border: "1px solid #eee", display: "grid", gap: 8, maxWidth: 640 }}>
            <label>
              Record ID
              <input value={recordIdInput} onChange={(e) => setRecordIdInput(e.target.value)} placeholder="e.g. 1" />
            </label>
            <button onClick={viewRecord}>View</button>
            {status && <div><b>Status:</b> {status}</div>}
            {legacy && (
              <div style={{ background: "#fff5cc", border: "1px solid #ffe58f", padding: 8 }}>
                This record was uploaded before encryption and is publicly readable on IPFS.
              </div>
            )}
            {content && (
              <div>
                <h3>Record Content</h3>
                <pre style={{ whiteSpace: "pre-wrap" }}>{content}</pre>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
