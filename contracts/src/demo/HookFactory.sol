// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Standard deterministic creation helper used by the local deployment script.
/// Salt mining occurs offchain; the hook constructor validates its permission bits.
contract HookFactory {
    error DeploymentFailed();
    event Deployed(address indexed deployed, bytes32 salt);
    function deploy(bytes32 salt, bytes memory creationCode) external returns (address deployed) {
        assembly ("memory-safe") { deployed := create2(0, add(creationCode, 0x20), mload(creationCode), salt) }
        if (deployed == address(0)) revert DeploymentFailed();
        emit Deployed(deployed, salt);
    }
}
