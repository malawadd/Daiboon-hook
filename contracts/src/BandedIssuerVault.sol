// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IssuerVault} from "./IssuerVault.sol";
import {OperatorRegistry} from "./OperatorRegistry.sol";
import {ServiceEscrow} from "./ServiceEscrow.sol";

interface IV3ReferenceFactory {
    function getPool(address token0, address token1, uint24 fee) external view returns (address);
}

interface IV3ReferencePool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function liquidity() external view returns (uint128);
    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool);
}

/// @notice Opt-in vault. Every successful operator action leaves the vault's own
/// positions above the signed floor at every tick in a fixed half-open band.
contract BandedIssuerVault is IssuerVault {
    bytes32 private constant BAND_TERMS = keccak256("Daiboon.BandedIssuerVault.v1");
    uint256 private constant BPS = 10_000;

    int24 public immutable bandLower;
    int24 public immutable bandUpper;
    uint128 public immutable liquidityFloor;

    struct V3LaunchReference {
        address factory;
        address pool;
        uint24 poolFee;
        uint160 anchorSqrtPriceX96;
        uint16 maxDriftBps;
        uint64 deadline;
    }

    struct Epoch {
        address provider;
        uint64 openedAt;
        uint64 closedAt;
        ServiceEscrow escrow;
        uint256 agreementId;
        bytes32 terms;
    }

    mapping(uint64 => Epoch) private epochs;

    error BelowBandFloor(int24 tick, uint256 liquidity, uint128 required);
    error LaunchPriceExpired(uint64 deadline);
    error InvalidLaunchReference();
    error LaunchPriceDrift(uint160 anchorSqrtPriceX96, uint160 sqrtPriceX96, uint16 maxDriftBps);
    event V3LaunchPrice(
        address indexed pool, uint160 anchorSqrtPriceX96, uint160 sqrtPriceX96, uint16 maxDriftBps, uint64 deadline
    );

    constructor(
        IPoolManager manager_, address issuer_, OperatorRegistry registry_, PoolKey memory key_,
        int24 minTick_, int24 maxTick_, uint128 limit_, uint128 minimumFunding0_, uint128 minimumFunding1_,
        int24 bandLower_, int24 bandUpper_, uint128 liquidityFloor_
    ) IssuerVault(manager_, issuer_, registry_, key_, minTick_, maxTick_, limit_, minimumFunding0_, minimumFunding1_) {
        if (bandLower_ >= bandUpper_ || bandLower_ < minTick_ || bandUpper_ > maxTick_
            || bandLower_ < TickMath.MIN_TICK || bandUpper_ > TickMath.MAX_TICK
            || bandLower_ % key_.tickSpacing != 0 || bandUpper_ % key_.tickSpacing != 0
            || liquidityFloor_ == 0 || liquidityFloor_ > limit_) revert BadConfiguration();
        bandLower = bandLower_;
        bandUpper = bandUpper_;
        liquidityFloor = liquidityFloor_;
    }

    /// @notice The issuer authorizes the V3 factory, exact pool and tolerated drift in calldata.
    /// The V4 pool starts at the V3 spot observed in this transaction, in the same token order.
    function launchAtV3Reference(uint24 fee, V3LaunchReference calldata priceReference)
        external onlyIssuer nonReentrant returns (uint160 sqrtPriceX96)
    {
        if (block.timestamp > priceReference.deadline) revert LaunchPriceExpired(priceReference.deadline);
        uint160 anchor = priceReference.anchorSqrtPriceX96;
        uint256 drift = priceReference.maxDriftBps;
        if (!_validSqrtPrice(anchor) || drift >= BPS || priceReference.factory.code.length == 0
            || priceReference.pool.code.length == 0) revert InvalidLaunchReference();

        address token0 = Currency.unwrap(key.currency0);
        address token1 = Currency.unwrap(key.currency1);
        IV3ReferencePool pool = IV3ReferencePool(priceReference.pool);
        if (IV3ReferenceFactory(priceReference.factory).getPool(token0, token1, priceReference.poolFee) != priceReference.pool
            || pool.token0() != token0 || pool.token1() != token1 || pool.liquidity() == 0) revert InvalidLaunchReference();

        bool unlocked;
        (sqrtPriceX96,,,,,, unlocked) = pool.slot0();
        if (!unlocked || !_validSqrtPrice(sqrtPriceX96)) revert InvalidLaunchReference();
        if (_scaledSquareLess(sqrtPriceX96, BPS, anchor, BPS - drift)
            || _scaledSquareLess(anchor, BPS + drift, sqrtPriceX96, BPS)) {
            revert LaunchPriceDrift(anchor, sqrtPriceX96, priceReference.maxDriftBps);
        }

        _launch(sqrtPriceX96, fee);
        emit V3LaunchPrice(priceReference.pool, anchor, sqrtPriceX96, priceReference.maxDriftBps, priceReference.deadline);
    }

    function _validSqrtPrice(uint160 value) private pure returns (bool) {
        return value >= TickMath.MIN_SQRT_PRICE && value < TickMath.MAX_SQRT_PRICE;
    }

    function _scaledSquareLess(uint160 a, uint256 aScale, uint160 b, uint256 bScale) private pure returns (bool) {
        (uint256 aHigh, uint256 aLow) = _fullMultiply(a, uint256(a) * aScale);
        (uint256 bHigh, uint256 bLow) = _fullMultiply(b, uint256(b) * bScale);
        return aHigh < bHigh || (aHigh == bHigh && aLow < bLow);
    }

    /// @dev The square of a uint160 price can exceed one word. Preserve both words for exact drift comparison.
    function _fullMultiply(uint256 a, uint256 b) private pure returns (uint256 high, uint256 low) {
        assembly ("memory-safe") {
            let m := mulmod(a, b, not(0))
            low := mul(a, b)
            high := sub(sub(m, low), lt(m, low))
        }
    }

    /// @notice Bounds the provider's authority by the active epoch and underlying
    /// time agreement. Evidence still has to establish actual delivery within it.
    function operatorSpan(uint64 epoch) external view returns (address provider, bytes32 terms, uint64 start, uint64 end) {
        Epoch storage record = epochs[epoch];
        provider = record.provider;
        if (provider == address(0)) return (provider, bytes32(0), 0, 0);

        terms = record.terms;
        uint64 cancelledAt;
        bool cancelled;
        (,,,, start, end, cancelledAt,, cancelled) = record.escrow.agreements(record.agreementId);
        if (record.openedAt > start) start = record.openedAt;
        if (record.closedAt != 0 && record.closedAt < end) end = record.closedAt;
        if (cancelled && cancelledAt < end) end = cancelledAt;
    }

    function _termsHashFor(uint256 agreementId) internal view override returns (bytes32) {
        return keccak256(abi.encode(BAND_TERMS, super._termsHashFor(agreementId), bandLower, bandUpper, liquidityFloor));
    }

    function _afterOperatorChange(address previous) internal override {
        if (previous != address(0)) epochs[operatorEpoch - 1].closedAt = uint64(block.timestamp);
        if (operator != address(0)) {
            epochs[operatorEpoch] = Epoch(
                operator, uint64(block.timestamp), 0, serviceEscrow, serviceAgreementId, operatorTermsHash
            );
        }
    }

    function _enforceOperatorPositionPolicy() internal view override {
        if (msg.sender == issuer) return;
        PositionView[] memory positions = getPositions();
        _checkTick(positions, bandLower);
        // Liquidity can decrease only at a position's upper edge.
        for (uint256 i; i < positions.length; ++i) {
            int24 upper = positions[i].upper;
            if (upper > bandLower && upper < bandUpper) _checkTick(positions, upper);
        }
    }

    function _checkTick(PositionView[] memory positions, int24 tick) private view {
        uint256 liquidity;
        for (uint256 i; i < positions.length; ++i) {
            PositionView memory position = positions[i];
            if (position.lower <= tick && tick < position.upper) liquidity += position.liquidity;
        }
        if (liquidity < liquidityFloor) revert BelowBandFloor(tick, liquidity, liquidityFloor);
    }
}
