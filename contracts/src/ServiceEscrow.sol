// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {TokenOps, IERC20Minimal} from "./TokenOps.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";

/// @notice Prepaid fixed-time service payments, separate from liquidity inventory.
/// This contract measures elapsed accepted service time, not operator competence,
/// price quality, uptime, organic trading volume, or investment performance.
contract ServiceEscrow {
    address public immutable issuer;
    address public immutable token;
    address public controller;
    uint256 public reserved;
    uint256 public nextAgreementId;
    bool private entered;
    struct Agreement {
        address provider;
        bytes32 mandateId;
        uint256 total;
        uint256 paid;
        uint64 start;
        uint64 end;
        uint64 cancelledAt;
        bool accepted;
        bool cancelled;
    }
    mapping(uint256 => Agreement) public agreements;
    error Unauthorized();
    error InvalidTerms();
    error InsufficientFunding();
    error Reentered();
    event Funded(uint256 amount);
    event AgreementCreated(uint256 indexed id, bytes32 indexed mandateId, address indexed provider, uint256 total, uint64 start, uint64 end);
    event Accepted(uint256 indexed id);
    event Claimed(uint256 indexed id, address indexed provider, uint256 amount);
    event Cancelled(uint256 indexed id, uint256 earned, uint256 released);
    event Refunded(uint256 amount);
    event ControllerSet(address indexed controller);
    constructor(address issuer_, address token_) {
        if (issuer_ == address(0) || token_ == address(0)) revert InvalidTerms();
        issuer = issuer_;
        token = token_;
    }
    modifier onlyIssuer() { if (msg.sender != issuer) revert Unauthorized(); _; }
    modifier nonReentrant() { if (entered) revert Reentered(); entered = true; _; entered = false; }
    function setController(address controller_) external onlyIssuer nonReentrant {
        if (controller_.code.length == 0 || (controller != address(0) && controller != controller_)) revert InvalidTerms();
        controller = controller_;
        emit ControllerSet(controller_);
    }
    function fund(uint256 amount) external onlyIssuer nonReentrant {
        uint256 beforeBalance = IERC20Minimal(token).balanceOf(address(this));
        TokenOps.transferFrom(token, issuer, address(this), amount);
        if (IERC20Minimal(token).balanceOf(address(this)) != beforeBalance + amount) revert InvalidTerms();
        emit Funded(amount);
    }
    function createAgreement(bytes32 mandateId, address provider, uint256 total, uint64 start, uint64 end) external onlyIssuer nonReentrant returns (uint256 id) {
        if (provider == address(0) || total == 0 || end <= start || start < block.timestamp) revert InvalidTerms();
        if (IERC20Minimal(token).balanceOf(address(this)) < reserved + total) revert InsufficientFunding();
        id = nextAgreementId++;
        agreements[id] = Agreement(provider, mandateId, total, 0, start, end, 0, false, false);
        reserved += total;
        emit AgreementCreated(id, mandateId, provider, total, start, end);
    }
    function acceptAgreement(uint256 id) external nonReentrant {
        Agreement storage a = agreements[id];
        if (msg.sender != a.provider) revert Unauthorized();
        if (a.accepted || a.cancelled || block.timestamp > a.start) revert InvalidTerms();
        a.accepted = true;
        emit Accepted(id);
    }
    function earned(uint256 id) public view returns (uint256) {
        Agreement storage a = agreements[id];
        if (!a.accepted) return 0;
        uint256 timestamp = a.cancelled ? a.cancelledAt : block.timestamp;
        if (timestamp <= a.start) return 0;
        if (timestamp >= a.end) return a.total;
        return FullMath.mulDiv(a.total, timestamp - a.start, a.end - a.start);
    }

    function agreed(uint256 id, bytes32 mandateId, address provider) public view returns (bool) {
        Agreement storage a = agreements[id];
        return a.accepted && !a.cancelled && a.mandateId == mandateId && a.provider == provider
            && block.timestamp < a.end && IERC20Minimal(token).balanceOf(address(this)) >= reserved;
    }
    function covers(uint256 id, bytes32 mandateId, address provider) external view returns (bool) {
        return agreed(id, mandateId, provider) && block.timestamp >= agreements[id].start;
    }
    function termsHash(uint256 id) external view returns (bytes32) {
        Agreement storage a = agreements[id];
        if (a.provider == address(0)) revert InvalidTerms();
        return keccak256(abi.encode(address(this), id, a.provider, a.mandateId, a.total, a.start, a.end));
    }
    function providerFor(uint256 id) external view returns (address) { return agreements[id].provider; }
    function claim(uint256 id) external nonReentrant returns (uint256 amount) {
        Agreement storage a = agreements[id];
        if (msg.sender != a.provider) revert Unauthorized();
        amount = earned(id) - a.paid;
        a.paid += amount;
        reserved -= amount;
        if (amount > 0) TokenOps.transfer(token, a.provider, amount);
        emit Claimed(id, a.provider, amount);
    }
    function cancelAgreement(uint256 id) external nonReentrant {
        if (msg.sender != issuer && msg.sender != controller) revert Unauthorized();
        Agreement storage a = agreements[id];
        if (a.provider == address(0)) revert InvalidTerms();
        if (a.cancelled) return;
        uint256 vested = earned(id);
        a.cancelled = true;
        a.cancelledAt = uint64(block.timestamp);
        reserved -= a.total - vested;
        emit Cancelled(id, vested, a.total - vested);
    }
    function refundUnreserved(uint256 amount) external onlyIssuer nonReentrant {
        if (IERC20Minimal(token).balanceOf(address(this)) < reserved + amount) revert InsufficientFunding();
        TokenOps.transfer(token, issuer, amount);
        emit Refunded(amount);
    }
}
