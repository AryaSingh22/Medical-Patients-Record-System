// Matches ocpr-contracts/src/KeyManager.sol: one keyring CID per (patient, reader).
export const keyManagerAbi = [
  "function setKeyPointer(uint256 patientId, address viewer, string keyCid)",
  "function getKeyPointer(uint256 patientId, address viewer) view returns (string)",
  "error ZeroAddress()",
  "error NotPatientOwner()",
] as const;
