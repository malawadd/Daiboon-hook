// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IDirectoryVault {
    function poolId() external view returns (bytes32);
    function issuer() external view returns (address);
    function manager() external view returns (address);
}
interface IDirectoryEscrow { function issuer() external view returns (address); }

/// @notice A discoverable registry of independently commissioned local markets.
/// Registration describes a bundle; hook registration still supplies risk approval.
contract MarketDirectory {
    address public immutable curator;
    address public immutable manager;
    struct Entry { bytes32 id; bytes32 poolId; address issuer; address asset; address vault; address escrow; bytes32 configHash; }
    Entry[] private entries;
    mapping(bytes32 => bool) public registered;
    event MarketCreated(bytes32 indexed id, bytes32 indexed poolId, address indexed issuer,
        address asset, address vault, address escrow, bytes32 configHash);
    constructor(address curator_, address manager_) { curator = curator_; manager = manager_; }
    function register(bytes32 id, address asset, address vault, address escrow, bytes32 configHash) external {
        require(msg.sender == curator && !registered[id], "authority");
        require(asset.code.length > 0 && vault.code.length > 0 && escrow.code.length > 0, "code");
        IDirectoryVault v = IDirectoryVault(vault);
        require(v.manager() == manager && v.issuer() == IDirectoryEscrow(escrow).issuer(), "bundle");
        registered[id] = true;
        entries.push(Entry(id, v.poolId(), v.issuer(), asset, vault, escrow, configHash));
        emit MarketCreated(id, v.poolId(), v.issuer(), asset, vault, escrow, configHash);
    }
    function count() external view returns (uint256) { return entries.length; }
    function get(uint256 index) external view returns (Entry memory) { return entries[index]; }
}
