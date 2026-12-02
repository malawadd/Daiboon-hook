// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";

interface IRegisteredVault {
    function issuer() external view returns (address);
    function manager() external view returns (IPoolManager);
    function poolId() external view returns (bytes32);
}

/// @notice Enforces an explicitly authorized cumulative net quote-outflow allowance.
/// It is not a balance floor, price guarantee, loss limit, or promise of continuous depth.
/// No swap function or arbitrary-call entrypoint exists: hook-initiated swaps would
/// bypass v4 callbacks and are intentionally impossible through this contract.
contract MandateHook is IHooks {
    using PoolIdLibrary for PoolKey;

    uint160 public constant REQUIRED_FLAGS = (1 << 13) | (1 << 11) | (1 << 9) | (1 << 7) | (1 << 6);
    uint256 public constant MAX_BUDGET = type(uint128).max;
    IPoolManager public immutable manager;
    address public immutable curator;
    Currency public immutable quote;

    struct Policy {
        address issuer;
        address vault;
        uint256 budget;
        int256 netOutflow;
        uint64 validUntil;
        uint24 minFee;
        uint24 maxFee;
        bool initialized;
        bool paused;
    }
    mapping(bytes32 => Policy) public policies;
    mapping(bytes32 => uint256) internal protocolBefore;
    mapping(bytes32 => bool) internal swapInProgress;

    error Unauthorized();
    error BadConfiguration();
    error AlreadyRegistered();
    error Unavailable();
    error BudgetExceeded(int256 attemptedNetOutflow, uint256 budget);
    error UnsupportedCallback();
    event Registered(bytes32 indexed poolId, address indexed issuer, address indexed vault, uint256 budget);
    event BudgetChanged(bytes32 indexed poolId, uint256 previousBudget, uint256 newBudget);
    event PauseChanged(bytes32 indexed poolId, bool paused);
    event ExpiryChanged(bytes32 indexed poolId, uint64 validUntil);
    event FlowAccounted(bytes32 indexed poolId, int256 quoteDelta, uint256 protocolFee, int256 netOutflow);
    event FeeChanged(bytes32 indexed poolId, uint24 fee);

    constructor(IPoolManager manager_, address curator_, Currency quote_) {
        if (address(manager_) == address(0) || curator_ == address(0) || Currency.unwrap(quote_) == address(0)) revert BadConfiguration();
        manager = manager_;
        curator = curator_;
        quote = quote_;
        Hooks.Permissions memory permissions;
        permissions.beforeInitialize = true;
        permissions.beforeAddLiquidity = true;
        permissions.beforeRemoveLiquidity = true;
        permissions.beforeSwap = true;
        permissions.afterSwap = true;
        Hooks.validateHookPermissions(this, permissions);
    }

    modifier onlyManager() { if (msg.sender != address(manager)) revert Unauthorized(); _; }

    function registerPool(PoolKey calldata key, address vault, uint256 budget, uint64 validUntil, uint24 minFee, uint24 maxFee) external {
        if (msg.sender != curator) revert Unauthorized();
        bytes32 id = PoolId.unwrap(key.toId());
        if (policies[id].vault != address(0)) revert AlreadyRegistered();
        if (vault.code.length == 0 || address(key.hooks) != address(this) || key.fee != LPFeeLibrary.DYNAMIC_FEE_FLAG
            || (Currency.unwrap(key.currency0) != Currency.unwrap(quote) && Currency.unwrap(key.currency1) != Currency.unwrap(quote))
            || budget > MAX_BUDGET || validUntil <= block.timestamp || minFee > maxFee || maxFee > 100_000
            || IRegisteredVault(vault).manager() != manager || IRegisteredVault(vault).poolId() != id) revert BadConfiguration();
        address issuer = IRegisteredVault(vault).issuer();
        if (issuer == address(0)) revert BadConfiguration();
        policies[id] = Policy(issuer, vault, budget, 0, validUntil, minFee, maxFee, false, false);
        emit Registered(id, issuer, vault, budget);
    }

    function setBudget(bytes32 id, uint256 nextBudget) external {
        Policy storage p = policies[id];
        if (msg.sender != p.issuer) revert Unauthorized();
        if (nextBudget > MAX_BUDGET || int256(nextBudget) < p.netOutflow) revert BadConfiguration();
        emit BudgetChanged(id, p.budget, nextBudget);
        p.budget = nextBudget;
    }

    function setPaused(bytes32 id, bool paused) external {
        Policy storage p = policies[id];
        if (msg.sender != p.issuer && (msg.sender != curator || !paused)) revert Unauthorized();
        p.paused = paused;
        emit PauseChanged(id, paused);
    }

    function extendExpiry(bytes32 id, uint64 validUntil) external {
        Policy storage p = policies[id];
        if (msg.sender != p.issuer) revert Unauthorized();
        if (validUntil <= block.timestamp) revert BadConfiguration();
        p.validUntil = validUntil;
        emit ExpiryChanged(id, validUntil);
    }

    function updateFee(PoolKey calldata key, uint24 fee) external {
        bytes32 id = PoolId.unwrap(key.toId());
        Policy storage p = policies[id];
        if (msg.sender != p.vault) revert Unauthorized();
        if (!p.initialized || p.paused || block.timestamp >= p.validUntil) revert Unavailable();
        if (fee < p.minFee || fee > p.maxFee) revert BadConfiguration();
        manager.updateDynamicLPFee(key, fee);
        emit FeeChanged(id, fee);
    }

    function remainingAllowance(bytes32 id) external view returns (uint256) {
        Policy storage p = policies[id];
        if (p.netOutflow >= 0) return p.budget - uint256(p.netOutflow);
        // -(minInt256) is not representable. Offset before negation and work in
        // uint256, whose range contains MAX_BUDGET + abs(any int256).
        return p.budget + uint256(-(p.netOutflow + 1)) + 1;
    }

    function isOperating(bytes32 id) external view returns (bool) {
        Policy storage p = policies[id];
        return p.initialized && !p.paused && block.timestamp < p.validUntil;
    }

    function termsHash(bytes32 id) external view returns (bytes32) {
        Policy storage p = policies[id];
        return keccak256(abi.encode(block.chainid, address(this), address(manager), id, p.issuer, p.vault,
            Currency.unwrap(quote), p.budget, p.validUntil, p.minFee, p.maxFee));
    }

    function beforeInitialize(address sender, PoolKey calldata key, uint160) external onlyManager returns (bytes4) {
        Policy storage p = policies[PoolId.unwrap(key.toId())];
        if (sender != p.vault || p.vault == address(0)) revert Unauthorized();
        if (p.initialized || p.paused || block.timestamp >= p.validUntil) revert Unavailable();
        p.initialized = true;
        return this.beforeInitialize.selector;
    }

    function beforeAddLiquidity(address sender, PoolKey calldata key, ModifyLiquidityParams calldata, bytes calldata) external view onlyManager returns (bytes4) {
        Policy storage p = policies[PoolId.unwrap(key.toId())];
        if (sender != p.vault) revert Unauthorized();
        if (!p.initialized || p.paused || block.timestamp >= p.validUntil) revert Unavailable();
        return this.beforeAddLiquidity.selector;
    }

    function beforeRemoveLiquidity(address sender, PoolKey calldata key, ModifyLiquidityParams calldata, bytes calldata) external view onlyManager returns (bytes4) {
        if (sender != policies[PoolId.unwrap(key.toId())].vault) revert Unauthorized();
        return this.beforeRemoveLiquidity.selector;
    }

    function beforeSwap(address, PoolKey calldata key, SwapParams calldata, bytes calldata) external virtual onlyManager returns (bytes4, BeforeSwapDelta, uint24) {
        bytes32 id = PoolId.unwrap(key.toId());
        Policy storage p = policies[id];
        if (!p.initialized || p.paused || block.timestamp >= p.validUntil || swapInProgress[id]) revert Unavailable();
        swapInProgress[id] = true;
        protocolBefore[id] = manager.protocolFeesAccrued(quote);
        return (this.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }

    function afterSwap(address, PoolKey calldata key, SwapParams calldata, BalanceDelta delta, bytes calldata) external virtual onlyManager returns (bytes4, int128) {
        bytes32 id = PoolId.unwrap(key.toId());
        if (!swapInProgress[id]) revert Unavailable();
        Policy storage p = policies[id];
        uint256 fee = manager.protocolFeesAccrued(quote) - protocolBefore[id];
        int256 q = Currency.unwrap(key.currency0) == Currency.unwrap(quote) ? int256(delta.amount0()) : int256(delta.amount1());
        int256 next = p.netOutflow + q + int256(fee);
        if (next > int256(p.budget)) revert BudgetExceeded(next, p.budget);
        p.netOutflow = next;
        delete protocolBefore[id];
        delete swapInProgress[id];
        emit FlowAccounted(id, q, fee, next);
        return (this.afterSwap.selector, 0);
    }

    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure returns (bytes4) { revert UnsupportedCallback(); }
    function afterAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, BalanceDelta, BalanceDelta, bytes calldata) external pure returns (bytes4, BalanceDelta) { revert UnsupportedCallback(); }
    function afterRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, BalanceDelta, BalanceDelta, bytes calldata) external pure returns (bytes4, BalanceDelta) { revert UnsupportedCallback(); }
    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) { revert UnsupportedCallback(); }
    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) { revert UnsupportedCallback(); }
}
