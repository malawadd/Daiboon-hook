// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";

contract MarketLens {
    function sqrtAtTick(int24 tick) external pure returns (uint160) { return TickMath.getSqrtPriceAtTick(tick); }
    function amountsForLiquidity(uint160 price, int24 lower, int24 upper, uint128 liquidity) external pure returns (uint256 amount0, uint256 amount1) {
        uint160 lo = TickMath.getSqrtPriceAtTick(lower);
        uint160 hi = TickMath.getSqrtPriceAtTick(upper);
        if (price <= lo) amount0 = SqrtPriceMath.getAmount0Delta(lo, hi, liquidity, false);
        else if (price < hi) {
            amount0 = SqrtPriceMath.getAmount0Delta(price, hi, liquidity, false);
            amount1 = SqrtPriceMath.getAmount1Delta(lo, price, liquidity, false);
        } else amount1 = SqrtPriceMath.getAmount1Delta(lo, hi, liquidity, false);
    }
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    IPoolManager public immutable manager;
    constructor(IPoolManager manager_) { manager = manager_; }
    function poolState(PoolKey calldata key) external view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee, uint128 liquidity) {
        (sqrtPriceX96, tick, protocolFee, lpFee) = manager.getSlot0(key.toId());
        liquidity = manager.getLiquidity(key.toId());
    }
}
