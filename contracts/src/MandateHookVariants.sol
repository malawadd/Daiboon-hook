// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {MandateHook} from "./MandateHook.sol";

/// @dev Shares the V14 policy and public interface across the callback experiments.
abstract contract MandateHookSwapVariant is MandateHook {
    using PoolIdLibrary for PoolKey;

    constructor(IPoolManager manager_, address curator_, Currency quote_) MandateHook(manager_, curator_, quote_) {}

    function beforeSwap(address, PoolKey calldata key, SwapParams calldata params, bytes calldata)
        external virtual override onlyManager returns (bytes4, BeforeSwapDelta, uint24)
    {
        bytes32 id = PoolId.unwrap(key.toId());
        Policy storage p = policies[id];
        if (!p.initialized || p.paused || block.timestamp >= p.validUntil || _swapIsActive(id)) revert Unavailable();
        _setSwapActive(id, true);
        if (_sampleQuoteFee(key.currency0 == quote, params.zeroForOne)) {
            _writeProtocolBefore(id, manager.protocolFeesAccrued(quote));
        }
        return (this.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }

    function afterSwap(address, PoolKey calldata key, SwapParams calldata params, BalanceDelta delta, bytes calldata)
        external virtual override onlyManager returns (bytes4, int128)
    {
        bytes32 id = PoolId.unwrap(key.toId());
        if (!_swapIsActive(id)) revert Unavailable();
        Policy storage p = policies[id];
        bool quoteIsCurrency0 = key.currency0 == quote;
        bool sampleQuoteFee = _sampleQuoteFee(quoteIsCurrency0, params.zeroForOne);
        uint256 fee = sampleQuoteFee ? manager.protocolFeesAccrued(quote) - _readProtocolBefore(id) : 0;
        int256 q = quoteIsCurrency0 ? int256(delta.amount0()) : int256(delta.amount1());
        int256 next = p.netOutflow + q + int256(fee);
        if (next > int256(p.budget)) revert BudgetExceeded(next, p.budget);
        p.netOutflow = next;
        if (sampleQuoteFee) _writeProtocolBefore(id, 0);
        _setSwapActive(id, false);
        emit FlowAccounted(id, q, fee, next);
        return (this.afterSwap.selector, 0);
    }

    function _sampleQuoteFee(bool quoteIsCurrency0, bool zeroForOne) private pure returns (bool) {
        // The pinned PoolManager accrues protocol fees solely in the input currency between these callbacks.
        return !_onlySampleQuoteInput() || quoteIsCurrency0 == zeroForOne;
    }

    function _onlySampleQuoteInput() internal pure virtual returns (bool) {
        return false;
    }

    function _swapIsActive(bytes32 id) internal view virtual returns (bool) {
        return swapInProgress[id];
    }

    function _setSwapActive(bytes32 id, bool active) internal virtual {
        swapInProgress[id] = active;
    }

    function _readProtocolBefore(bytes32 id) internal view virtual returns (uint256) {
        return protocolBefore[id];
    }

    function _writeProtocolBefore(bytes32 id, uint256 amount) internal virtual {
        protocolBefore[id] = amount;
    }
}

/// @notice Uses per-pool transient scratch for both callbacks on Cancun or later.
contract MandateHookTransient is MandateHookSwapVariant {
    bytes32 private constant ACTIVE_SLOT = keccak256("Daiboon.MandateHookTransient.active");
    bytes32 private constant PROTOCOL_SLOT = keccak256("Daiboon.MandateHookTransient.protocolBefore");

    constructor(IPoolManager manager_, address curator_, Currency quote_)
        MandateHookSwapVariant(manager_, curator_, quote_)
    {}

    function _swapIsActive(bytes32 id) internal view override returns (bool active) {
        bytes32 slot = keccak256(abi.encode(id, ACTIVE_SLOT));
        assembly ("memory-safe") {
            active := tload(slot)
        }
    }

    function _setSwapActive(bytes32 id, bool active) internal override {
        bytes32 slot = keccak256(abi.encode(id, ACTIVE_SLOT));
        // The matching afterSwap clears this slot so later swaps in the same transaction can proceed.
        assembly ("memory-safe") {
            tstore(slot, active)
        }
    }

    function _readProtocolBefore(bytes32 id) internal view override returns (uint256 amount) {
        bytes32 slot = keccak256(abi.encode(id, PROTOCOL_SLOT));
        assembly ("memory-safe") {
            amount := tload(slot)
        }
    }

    function _writeProtocolBefore(bytes32 id, uint256 amount) internal override {
        bytes32 slot = keccak256(abi.encode(id, PROTOCOL_SLOT));
        assembly ("memory-safe") {
            tstore(slot, amount)
        }
    }
}

/// @notice Samples the quote protocol counter only for swaps whose input is quote.
contract MandateHookInputFee is MandateHookSwapVariant {
    constructor(IPoolManager manager_, address curator_, Currency quote_)
        MandateHookSwapVariant(manager_, curator_, quote_)
    {}

    function _onlySampleQuoteInput() internal pure override returns (bool) {
        return true;
    }
}

/// @notice Combines per-pool transient scratch and input-side-only quote fee sampling.
contract MandateHookTransientInputFee is MandateHookTransient {
    constructor(IPoolManager manager_, address curator_, Currency quote_)
        MandateHookTransient(manager_, curator_, quote_)
    {}

    function _onlySampleQuoteInput() internal pure override returns (bool) {
        return true;
    }
}
