// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice A deliberately small curated supplier registry. Approval is a curator decision,
/// not a claim that an operator is safe, profitable, or independently verified.
contract OperatorRegistry {
    address public immutable curator;
    mapping(address => bool) public approved;
    event OperatorApproval(address indexed operator, bool approved);
    error Unauthorized();
    error InvalidAddress();
    constructor(address curator_) {
        if (curator_ == address(0)) revert InvalidAddress();
        curator = curator_;
    }
    function setApproved(address operator, bool allowed) external {
        if (msg.sender != curator) revert Unauthorized();
        if (operator == address(0)) revert InvalidAddress();
        approved[operator] = allowed;
        emit OperatorApproval(operator, allowed);
    }
}
