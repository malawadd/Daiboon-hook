// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {LeashBase} from "./utils/LeashBase.sol";
import {EpochRecord, Position} from "../src/Leash.sol";
import {IssuerVault} from "../daiboon-trial/contracts/src/IssuerVault.sol";
import {MandateHook} from "../daiboon-trial/contracts/src/MandateHook.sol";
import {OperatorRegistry} from "../daiboon-trial/contracts/src/OperatorRegistry.sol";
import {ServiceEscrow} from "../daiboon-trial/contracts/src/ServiceEscrow.sol";
import {CustomRevert} from "v4-core/libraries/CustomRevert.sol";
import {Hooks} from "v4-core/libraries/Hooks.sol";
import {StateLibrary} from "v4-core/libraries/StateLibrary.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {SwapParams} from "v4-core/types/PoolOperation.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {PoolSwapTest} from "v4-core/test/PoolSwapTest.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

contract LeashMatchedService is LeashBase {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint256 private constant CAP = 10e18;
    uint256 private constant SELL_SIZE = 5e18;
    uint256 private constant MIN_QUOTE = 4.75e18;
    uint24 private constant FEE = 10_000;

    address private leashHolder = makeAddr("leashHolder");
    address private cappedHolder = makeAddr("cappedHolder");
    PoolKey private cappedKey;
    MandateHook private cappedHook;
    IssuerVault private cappedVault;

    function testMatched_SameOrdersUntilQuoteCap() public {
        _win();
        _openCappedPool();
        _fund(leashHolder, 30e18, 0);
        _fund(cappedHolder, 30e18, 0);
        _verifyOpening();

        uint256 cumulative;
        for (uint256 order = 1; order <= 3; order++) {
            bytes32 beforeOrder = _poolState(key);
            assertEq(_poolState(cappedKey), beforeOrder, "same state before each order");
            uint256 quoteFromLeash = _sale(key, leashHolder);
            cumulative += quoteFromLeash;
            emit log_named_uint("order", order);
            emit log_named_uint("Leash holder quote", quoteFromLeash);
            emit log_named_uint("Leash cumulative quote", cumulative);

            if (order < 3) {
                assertLt(cumulative, CAP);
                uint256 quoteFromCapped = _sale(cappedKey, cappedHolder);
                assertEq(quoteFromLeash, quoteFromCapped, "same wallet proceeds before cap");
                assertEq(_poolState(key), _poolState(cappedKey), "same post-fill price and liquidity");
                assertEq(cappedHook.remainingAllowance(cappedVault.poolId()), CAP - cumulative);
                emit log_named_uint("V14 holder quote", quoteFromCapped);
                emit log_named_uint("V14 cumulative quote", cumulative);
                _next(1 minutes);
            } else {
                assertGt(cumulative, CAP);
                _verifyCapRefusal(beforeOrder, cumulative);
            }
        }

        (bool inRange, bool deep, bool onPace,) = leash.compliance(key);
        assertTrue(inRange && deep && onPace);
        vm.warp(auctionEnd + 1 days);
        leash.settle(key, 0);
        EpochRecord memory epoch = leash.epochRecord(key.toId(), 0);
        assertTrue(epoch.clean);
        assertEq(epoch.inSecs, 1 days);
        assertEq(epoch.outSecs, 0);
        emit log_named_uint("Leash epoch compliant seconds", epoch.inSecs);
    }

    function _openCappedPool() internal {
        OperatorRegistry registry = new OperatorRegistry(address(this));
        registry.setApproved(alice, true);
        address quote = Currency.unwrap(currency1);
        address hookAddress = address(uint160((0x5555 << 144) | 0x2ac0));
        deployCodeTo("MandateHook.sol:MandateHook", abi.encode(manager, address(this), currency1), hookAddress);
        cappedHook = MandateHook(hookAddress);
        cappedKey = PoolKey(currency0, currency1, key.fee, key.tickSpacing, IHooks(hookAddress));

        int24 minTick = TickMath.minUsableTick(key.tickSpacing);
        int24 maxTick = TickMath.maxUsableTick(key.tickSpacing);
        Position memory managed = _initial();
        uint128 anchor = _terms().anchorLiquidity;
        cappedVault = new IssuerVault(
            manager, address(this), registry, cappedKey, minTick, maxTick, managed.liquidity + anchor, 100e18, 100e18
        );
        uint64 start = uint64(block.timestamp);
        uint64 end = start + 3 days;
        cappedHook.registerPool(cappedKey, address(cappedVault), CAP, end, FEE, FEE);

        ServiceEscrow escrow = new ServiceEscrow(address(this), quote);
        MockERC20(quote).approve(address(escrow), 1e18);
        escrow.fund(1e18);
        escrow.setController(address(cappedVault));
        uint256 agreement = escrow.createAgreement(cappedVault.poolId(), alice, 1e18, start, end);
        _approve(address(cappedVault));
        cappedVault.fund(Currency.unwrap(currency0), 100e18);
        cappedVault.fund(quote, 100e18);
        cappedVault.configureService(escrow, agreement);
        cappedVault.proposeOperator(alice);
        vm.startPrank(alice);
        escrow.acceptAgreement(agreement);
        cappedVault.acceptOperator();
        vm.stopPrank();
        cappedVault.launch(SQRT_PRICE_1_1, FEE);

        IssuerVault.PositionChange[] memory positions = new IssuerVault.PositionChange[](2);
        positions[0] = _position(managed.tickLower, managed.tickUpper, managed.liquidity);
        positions[1] = _position(minTick, maxTick, anchor);
        vm.prank(alice);
        cappedVault.modifyPositions(positions);
    }

    function _position(int24 lower, int24 upper, uint128 liquidity)
        private
        pure
        returns (IssuerVault.PositionChange memory)
    {
        return IssuerVault.PositionChange(lower, upper, int256(uint256(liquidity)), 100e18, 100e18, 0, 0);
    }

    function _verifyOpening() internal {
        assertEq(MockERC20(Currency.unwrap(currency0)).decimals(), 18);
        assertEq(MockERC20(Currency.unwrap(currency1)).decimals(), 18);
        (uint160 price, int24 tick, uint24 protocolFee, uint24 lpFee) = manager.getSlot0(key.toId());
        assertEq(price, SQRT_PRICE_1_1);
        assertEq(tick, 0);
        assertEq(protocolFee, 0);
        assertEq(lpFee, FEE);
        assertEq(_poolState(key), _poolState(cappedKey));
        assertEq(_m().manager, alice);
        assertEq(cappedVault.operator(), alice);
        assertEq(_anchorLiquidity(), 20e18);
        assertEq(_m().liquidity, 1_000e18);
        IssuerVault.PositionView[] memory positions = cappedVault.getPositions();
        assertEq(positions.length, 2);
        assertEq(positions[0].lower, _m().tickLower);
        assertEq(positions[0].upper, _m().tickUpper);
        assertEq(positions[0].liquidity, _m().liquidity);
        assertEq(positions[1].lower, TickMath.minUsableTick(key.tickSpacing));
        assertEq(positions[1].upper, TickMath.maxUsableTick(key.tickSpacing));
        assertEq(positions[1].liquidity, _anchorLiquidity());
        uint256 idle0 = _bal(currency0, address(cappedVault));
        uint256 idle1 = _bal(currency1, address(cappedVault));
        assertEq(idle0, _m().idle0);
        assertEq(idle1, _m().idle1);
        emit log_named_uint("launch deployed per pool", 100e18 - idle0);
        emit log_named_uint("quote deployed per pool", 100e18 - idle1);
        emit log_named_uint("active liquidity per pool", manager.getLiquidity(key.toId()));
    }

    function _poolState(PoolKey memory pool) internal view returns (bytes32) {
        (uint160 price, int24 tick, uint24 protocolFee, uint24 lpFee) = manager.getSlot0(pool.toId());
        return keccak256(abi.encode(price, tick, protocolFee, lpFee, manager.getLiquidity(pool.toId())));
    }

    function _sale(PoolKey memory pool, address holder) internal returns (uint256 quote) {
        uint256 launchBefore = _bal(currency0, holder);
        uint256 quoteBefore = _bal(currency1, holder);
        vm.prank(holder);
        swapRouter.swap(pool, _order(), PoolSwapTest.TestSettings(false, false), ZERO_BYTES);
        assertEq(launchBefore - _bal(currency0, holder), SELL_SIZE);
        quote = _bal(currency1, holder) - quoteBefore;
        assertGe(quote, MIN_QUOTE);
    }

    function _verifyCapRefusal(bytes32 beforeOrder, uint256 attemptedCumulative) internal {
        uint256 launchBefore = _bal(currency0, cappedHolder);
        uint256 quoteBefore = _bal(currency1, cappedHolder);
        uint256 remaining = cappedHook.remainingAllowance(cappedVault.poolId());
        uint256 swapPayout = attemptedCumulative - quoteBefore;
        assertGt(swapPayout, remaining);
        SwapParams memory params = _order();
        vm.expectRevert(abi.encodeWithSelector(
            CustomRevert.WrappedError.selector, address(cappedHook), IHooks.afterSwap.selector,
            abi.encodeWithSelector(MandateHook.BudgetExceeded.selector, int256(attemptedCumulative), CAP),
            abi.encodeWithSelector(Hooks.HookCallFailed.selector)
        ));
        vm.prank(cappedHolder);
        swapRouter.swap(cappedKey, params, PoolSwapTest.TestSettings(false, false), ZERO_BYTES);
        assertEq(_bal(currency0, cappedHolder), launchBefore);
        assertEq(_bal(currency1, cappedHolder), quoteBefore);
        assertEq(_poolState(cappedKey), beforeOrder);
        assertEq(cappedHook.remainingAllowance(cappedVault.poolId()), remaining);
        assertEq(CAP - remaining, quoteBefore);
        emit log_string("V14 BudgetExceeded, unchanged holder balances and pool state");
        emit log_named_uint("V14 holder quote from refused order", 0);
        emit log_named_uint("V14 cumulative quote", quoteBefore);
        emit log_named_uint("V14 remaining quote allowance", remaining);
    }

    function _order() internal pure returns (SwapParams memory) {
        return SwapParams(true, -int256(SELL_SIZE), TickMath.getSqrtPriceAtTick(-500));
    }
}
