// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TokenOps} from "../TokenOps.sol";

/// @notice Small local demonstration router with caller-funded settlement and slippage
/// bounds. A production router integration remains a separate review task.
contract DemoSwapRouter is IUnlockCallback {
    IPoolManager public immutable manager;
    bool private entered;
    error Unauthorized();
    error Slippage();
    error Expired();
    constructor(IPoolManager manager_) { manager = manager_; }
    function swap(PoolKey calldata key, SwapParams calldata params, uint256 maxInput, uint256 minOutput, uint256 deadline) external returns (BalanceDelta result) {
        if (entered) revert Unauthorized();
        if (block.timestamp > deadline) revert Expired();
        entered = true;
        result = abi.decode(manager.unlock(abi.encode(msg.sender, key, params, maxInput, minOutput)), (BalanceDelta));
        entered = false;
    }
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager) || !entered) revert Unauthorized();
        (address payer, PoolKey memory key, SwapParams memory params, uint256 maxInput, uint256 minOutput) = abi.decode(data, (address, PoolKey, SwapParams, uint256, uint256));
        BalanceDelta d = manager.swap(key, params, "");
        int128 input = params.zeroForOne ? d.amount0() : d.amount1();
        int128 output = params.zeroForOne ? d.amount1() : d.amount0();
        if (input > 0 || output < 0 || uint256(-int256(input)) > maxInput || uint256(uint128(output)) < minOutput) revert Slippage();
        _settle(key.currency0, d.amount0(), payer);
        _settle(key.currency1, d.amount1(), payer);
        return abi.encode(d);
    }
    function _settle(Currency currency, int128 amount, address payer) private {
        if (amount < 0) { manager.sync(currency); TokenOps.transferFrom(Currency.unwrap(currency), payer, address(manager), uint256(-int256(amount))); manager.settle(); }
        else if (amount > 0) manager.take(currency, payer, uint256(uint128(amount)));
    }
}
