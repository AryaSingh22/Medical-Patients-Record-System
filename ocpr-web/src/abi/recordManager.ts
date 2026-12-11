// Matches ocpr-contracts/src/RecordManager.sol. Keep the Record tuple in the contract's field order.
export const recordManagerAbi = [
  "event RecordCreated(uint256 indexed recordId, uint256 indexed patientId, string cid, bytes32 sha256sum, uint32 version, address indexed creator)",
  "event RecordUpdated(uint256 indexed newRecordId, uint256 indexed patientId, string cid, bytes32 sha256sum, uint32 version, uint256 parentRecordId)",
  "function createRecord(uint256 patientId, string cid, bytes32 sha256sum, bytes32 mimeTypeHash) returns (uint256)",
  "function updateRecord(uint256 recordId, string newCid, bytes32 newSha256sum) returns (uint256)",
  // Only the patient or someone with an unexpired TREAT grant can call this, so call it with a signer.
  "function getRecord(uint256 recordId) view returns (tuple(uint256 recordId, uint256 patientId, uint256 parentRecordId, bytes32 sha256sum, address creator, uint64 createdAt, uint32 version, bool exists, string cid))",
  "error ZeroAddress()",
  "error NotPatientOwner()",
  "error NoRecord()",
  "error InvalidInput()",
  "error EnforcedPause()",
] as const;
