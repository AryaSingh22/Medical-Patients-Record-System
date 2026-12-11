// Matches ocpr-contracts/src/PatientRegistry.sol. Keep the Patient tuple in the contract's field order.
export const patientRegistryAbi = [
  "event PatientRegistered(address indexed owner, uint256 indexed patientId, bytes32 nameHash, bytes32 dobHash)",
  "event DIDLinked(address indexed owner, string did)",
  "function isRegistered(address user) view returns (bool)",
  "function getPatient(address user) view returns (tuple(uint256 patientId, bytes32 nameHash, bytes32 dobHash, address owner, uint64 createdAt, bool exists, string did))",
  "function getPatientById(uint256 patientId) view returns (tuple(uint256 patientId, bytes32 nameHash, bytes32 dobHash, address owner, uint64 createdAt, bool exists, string did))",
  "function ownerOfPatient(uint256 patientId) view returns (address)",
  "function registerPatient(bytes32 nameHash, bytes32 dobHash) returns (uint256)",
  "function linkDid(string did)",
  "error AlreadyRegistered()",
  "error NotRegistered()",
  "error NoSuchPatient()",
  "error InvalidInput()",
] as const;
