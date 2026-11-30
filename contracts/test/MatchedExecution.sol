// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TokenOps, IERC20Minimal} from "../src/TokenOps.sol";

library MatchedSettlement {
    function settle(IPoolManager manager, Currency currency, int128 amount, address payer) internal {
        if (amount < 0) {
            manager.sync(currency);
            TokenOps.transferFrom(Currency.unwrap(currency), payer, address(manager), uint256(-int256(amount)));
            manager.settle();
        } else if (amount > 0) {
            manager.take(currency, payer, uint256(uint128(amount)));
        }
    }
}

/// @dev Experiment fixture with DemoSwapRouter's caller, deadline, slippage and
/// ERC20 settlement path and an independent atomic quote allowance.
contract MatchedAtomicRouter is IUnlockCallback {
    using PoolIdLibrary for PoolKey;

    IPoolManager public immutable manager;
    address public immutable controller;
    Currency public immutable quote;
    bool private entered;

    struct Policy {
        int256 netOutflow;
        uint128 budget;
        bool configured;
    }
    mapping(bytes32 => Policy) public policies;

    error Unauthorized();
    error Slippage();
    error Expired();
    error BudgetExceeded(int256 attemptedNetOutflow, uint256 budget);

    event FlowAccounted(bytes32 indexed poolId, int256 quoteDelta, uint256 protocolFee, int256 netOutflow);

    constructor(IPoolManager manager_, Currency quote_) {
        manager = manager_;
        quote = quote_;
        controller = msg.sender;
    }

    function configure(PoolKey calldata key, uint128 budget) external {
        bytes32 id = PoolId.unwrap(key.toId());
        if (msg.sender != controller || policies[id].configured) revert Unauthorized();
        if (Currency.unwrap(key.currency0) != Currency.unwrap(quote)
            && Currency.unwrap(key.currency1) != Currency.unwrap(quote)) revert Unauthorized();
        policies[id] = Policy(0, budget, true);
    }

    function swap(PoolKey calldata key, SwapParams calldata params, uint256 maxInput, uint256 minOutput, uint256 deadline)
        external returns (BalanceDelta result)
    {
        if (entered) revert Unauthorized();
        if (block.timestamp > deadline) revert Expired();
        entered = true;
        result = abi.decode(manager.unlock(abi.encode(msg.sender, key, params, maxInput, minOutput)), (BalanceDelta));
        entered = false;
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager) || !entered) revert Unauthorized();
        (address payer, PoolKey memory key, SwapParams memory params, uint256 maxInput, uint256 minOutput) =
            abi.decode(data, (address, PoolKey, SwapParams, uint256, uint256));
        bytes32 id = PoolId.unwrap(key.toId());
        Policy storage policy = policies[id];
        if (!policy.configured) revert Unauthorized();
        _stage(id, true);
        uint256 protocolBefore = manager.protocolFeesAccrued(quote);
        BalanceDelta delta = manager.swap(key, params, "");
        uint256 protocolFee = manager.protocolFeesAccrued(quote) - protocolBefore;
        int256 quoteDelta = Currency.unwrap(key.currency0) == Currency.unwrap(quote) ? delta.amount0() : delta.amount1();
        int256 next = policy.netOutflow + quoteDelta + int256(protocolFee);
        if (next > int256(uint256(policy.budget))) revert BudgetExceeded(next, policy.budget);
        policy.netOutflow = next;
        emit FlowAccounted(id, quoteDelta, protocolFee, next);

        int128 input = params.zeroForOne ? delta.amount0() : delta.amount1();
        int128 output = params.zeroForOne ? delta.amount1() : delta.amount0();
        if (input > 0 || output < 0 || uint256(-int256(input)) > maxInput || uint256(uint128(output)) < minOutput) {
            revert Slippage();
        }
        MatchedSettlement.settle(manager, key.currency0, delta.amount0(), payer);
        MatchedSettlement.settle(manager, key.currency1, delta.amount1(), payer);
        _stage(id, false);
        return abi.encode(delta);
    }

    function _stage(bytes32, bool) internal virtual {}
}

/// @dev Issuer-owned hookless position with delegated placement and issuer recovery.
/// Other LPs retain canonical v4 pool entry. The pool fee is fixed.
contract MatchedNativePosition is IUnlockCallback {
    IPoolManager public immutable manager;
    address public immutable issuer;
    address public operator;
    PoolKey public key;

    error Unauthorized();
    event PositionSettled(int256 liquidityChange, int128 amount0, int128 amount1, int128 fee0, int128 fee1);

    constructor(IPoolManager manager_, address operator_, PoolKey memory key_) {
        manager = manager_;
        issuer = msg.sender;
        operator = operator_;
        key = key_;
    }

    function reassign(address next) external {
        if (msg.sender != issuer) revert Unauthorized();
        operator = next;
    }

    function modify(int24 lower, int24 upper, int256 liquidity) external {
        if (msg.sender != issuer && (msg.sender != operator || liquidity <= 0)) revert Unauthorized();
        manager.unlock(abi.encode(ModifyLiquidityParams(lower, upper, liquidity, bytes32(0))));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert Unauthorized();
        ModifyLiquidityParams memory params = abi.decode(data, (ModifyLiquidityParams));
        (BalanceDelta delta, BalanceDelta fees) = manager.modifyLiquidity(key, params, "");
        MatchedSettlement.settle(manager, key.currency0, delta.amount0(), issuer);
        MatchedSettlement.settle(manager, key.currency1, delta.amount1(), issuer);
        emit PositionSettled(params.liquidityDelta, delta.amount0(), delta.amount1(), fees.amount0(), fees.amount1());
        return abi.encode(delta);
    }
}

/// @dev The only swap facility that can call the funded position's staging entry point.
contract MatchedEphemeralRouter is MatchedAtomicRouter {
    using PoolIdLibrary for PoolKey;

    mapping(bytes32 => MatchedEphemeralPosition) public positions;

    constructor(IPoolManager manager_, Currency quote_) MatchedAtomicRouter(manager_, quote_) {}

    function configurePosition(PoolKey calldata key, MatchedEphemeralPosition position) external {
        bytes32 id = PoolId.unwrap(key.toId());
        if (msg.sender != controller || address(positions[id]) != address(0)
            || position.poolId() != id || position.router() != address(this)) revert Unauthorized();
        positions[id] = position;
    }

    function _stage(bytes32 poolId, bool add) internal override {
        positions[poolId].stage(add);
    }
}

/// @dev Funded position inventory stays outside PoolManager between authorized swaps.
/// The range and liquidity are fixed for the experiment. Issuer recovery closes service.
contract MatchedEphemeralPosition {
    using PoolIdLibrary for PoolKey;

    IPoolManager public immutable manager;
    address public immutable issuer;
    address public immutable router;
    int24 public immutable lower;
    int24 public immutable upper;
    int256 public immutable liquidity;
    bytes32 public immutable poolId;
    PoolKey public key;
    address public operator;
    bool public enabled;
    bool public staged;
    uint256 public cumulativeFees0;
    uint256 public cumulativeFees1;

    error Unauthorized();
    event StageSettled(bool added, int128 amount0, int128 amount1, int128 fee0, int128 fee1);

    constructor(IPoolManager manager_, address router_, address operator_, PoolKey memory key_,
        int24 lower_, int24 upper_, int256 liquidity_)
    {
        manager = manager_;
        issuer = msg.sender;
        router = router_;
        operator = operator_;
        key = key_;
        poolId = PoolId.unwrap(key_.toId());
        lower = lower_;
        upper = upper_;
        liquidity = liquidity_;
    }

    function enable() external {
        if (msg.sender != operator) revert Unauthorized();
        enabled = true;
    }

    function reassign(address next) external {
        if (msg.sender != issuer) revert Unauthorized();
        operator = next;
    }

    function stage(bool add) external {
        if (msg.sender != router || !enabled || staged == add) revert Unauthorized();
        staged = add;
        (BalanceDelta delta, BalanceDelta fees) = manager.modifyLiquidity(key,
            ModifyLiquidityParams(lower, upper, add ? liquidity : -liquidity, bytes32(0)), "");
        _settle(key.currency0, delta.amount0());
        _settle(key.currency1, delta.amount1());
        cumulativeFees0 += uint128(fees.amount0());
        cumulativeFees1 += uint128(fees.amount1());
        emit StageSettled(add, delta.amount0(), delta.amount1(), fees.amount0(), fees.amount1());
    }

    function withdrawAll() external {
        if (msg.sender != issuer || staged) revert Unauthorized();
        enabled = false;
        address asset0 = Currency.unwrap(key.currency0);
        address asset1 = Currency.unwrap(key.currency1);
        TokenOps.transfer(asset0, issuer, IERC20Minimal(asset0).balanceOf(address(this)));
        TokenOps.transfer(asset1, issuer, IERC20Minimal(asset1).balanceOf(address(this)));
    }

    function _settle(Currency currency, int128 amount) private {
        if (amount < 0) {
            manager.sync(currency);
            TokenOps.transfer(Currency.unwrap(currency), address(manager), uint256(-int256(amount)));
            manager.settle();
        } else if (amount > 0) {
            manager.take(currency, address(this), uint256(uint128(amount)));
        }
    }
}
