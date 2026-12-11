// Matches ocpr-contracts/src/AccessManager.sol. Access is granted per patient, not per record.
export const accessManagerAbi = [
  "event AccessGranted(uint256 indexed patientId, address indexed user, bytes32 indexed role, uint64 expiry)",
  "event AccessRevoked(uint256 indexed patientId, address indexed user, bytes32 indexed role)",
  "function TREAT_ROLE() view returns (bytes32)",
  "function grant(uint256 patientId, address user, bytes32 role, uint64 expiry)",
  "function revoke(uint256 patientId, address user, bytes32 role)",
  "function hasAccess(uint256 patientId, address viewer, bytes32 role) view returns (bool)",
  "function accessExpiry(uint256 patientId, address user, bytes32 role) view returns (uint64)",
  "error ZeroAddress()",
  "error InvalidRole()",
  "error InvalidExpiry()",
  "error Unauthorized()",
  "error EnforcedPause()",
] as const;
