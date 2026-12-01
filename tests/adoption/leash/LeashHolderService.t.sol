// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {LeashBase} from "./utils/LeashBase.sol";
import {Leash, EpochRecord} from "../src/Leash.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {SwapParams} from "v4-core/types/PoolOperation.sol";
import {PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {PoolSwapTest} from "v4-core/test/PoolSwapTest.sol";

contract LeashHolderService is LeashBase {
    using PoolIdLibrary for PoolKey;

    address internal holder = makeAddr("holder");

    function setUp() public override {
        super.setUp();
        _fund(holder, 30e18, 0);
    }

    function testService_ActiveManagerAndCumulativeHolderPayout() public {
        _win();
        _assertCompliance("auction end");

        uint256 cumulativeQuote = _holderSale("active sale 1", 5e18, 5e18, 4.75e18);
        _next(1 minutes);
        cumulativeQuote += _holderSale("active sale 2", 5e18, 5e18, 4.75e18);
        assertLt(cumulativeQuote, 10e18);
        emit log_named_uint("cumulative quote after sale 2", cumulativeQuote);
        _next(1 minutes);
        cumulativeQuote += _holderSale("active sale 3", 5e18, 5e18, 4.75e18);
        assertGt(cumulativeQuote, 10e18);
        emit log_named_uint("cumulative quote after sale 3", cumulativeQuote);
        _assertCompliance("after sale 3");

        vm.warp(auctionEnd + 1 days);
        leash.settle(key, 0);
        EpochRecord memory epoch = _recordEpoch();
        assertTrue(epoch.clean);
        assertEq(epoch.inSecs, 1 days);
        assertEq(epoch.outSecs, 0);
        assertEq(_m().bond, 10e18);
        uint256 launchPay = leash.owed(alice, currency0);
        assertEq(launchPay, uint256(epoch.fees0) * 3000 / 10_000);
        assertGt(launchPay, 0);
        assertEq(leash.owed(alice, currency1), 0);
        uint256 claimed = _claim(alice, currency0);
        assertEq(claimed, launchPay);
        emit log_named_uint("manager launch tokens claimed", claimed);
        emit log_named_uint("manager quote bond still posted", _m().bond);
    }

    function testService_NoBidAndTreasuryClose() public {
        assertEq(_m().manager, address(0));
        _holderSale("open auction without bid", 1e18, 1e18, 0.95e18);
        vm.warp(auctionEnd + 1 hours);
        assertEq(_m().manager, address(0));
        _holderSale("expired auction without bid", 1e18, 1e18, 0.95e18);
        _close();
        _holderSale("closed no-bid mandate", 1e18, 0, 0);
    }

    function testService_SlashedManagerAndTreasuryClose() public {
        _win();
        vm.warp(auctionEnd + 21 hours);
        _swapTo(false, 100e18, 900);
        assertEq(_tick(), 900);

        vm.warp(auctionEnd + 1 days);
        leash.settle(key, 0);
        EpochRecord memory epoch = _recordEpoch();
        assertFalse(epoch.clean);
        assertEq(epoch.inSecs, 21 hours);
        assertEq(epoch.outSecs, 3 hours);
        assertTrue(_m().breached);
        assertEq(_m().bond, 0);
        assertEq(leash.owed(address(this), currency1), 10e18);
        assertEq(leash.owed(alice, currency0) + leash.owed(alice, currency1), 0);
        emit log_named_uint("former manager claimable fees", leash.owed(alice, currency0) + leash.owed(alice, currency1));
        vm.expectRevert(Leash.Breached.selector);
        vm.prank(alice);
        leash.setFee(key, 10_000);

        _holderSale("breached mandate still open", 1e18, 1e18, 0.95e18);
        _close();
        uint256 recoveredBond = _claim(address(this), currency1);
        assertEq(recoveredBond, 10e18);
        emit log_named_uint("treasury quote bond claimed", recoveredBond);
        _holderSale("closed breached mandate", 1e18, 0, 0);
    }

    function _holderSale(string memory label, uint256 requested, uint256 expectedDebit, uint256 minimumQuote)
        internal
        returns (uint256 quote)
    {
        uint256 launchBefore = _bal(currency0, holder);
        uint256 quoteBefore = _bal(currency1, holder);
        SwapParams memory params = SwapParams(true, -int256(requested), _sqrt(-500));
        PoolSwapTest.TestSettings memory settings = PoolSwapTest.TestSettings(false, false);
        vm.prank(holder);
        uint256 beforeCall = gasleft();
        swapRouter.swap(key, params, settings, ZERO_BYTES);
        uint256 gas = beforeCall - gasleft();
        uint256 debit = launchBefore - _bal(currency0, holder);
        quote = _bal(currency1, holder) - quoteBefore;
        assertEq(debit, expectedDebit);
        assertGe(quote, minimumQuote);
        if (expectedDebit == 0) assertEq(quote, 0);
        emit log_string(label);
        emit log_named_uint("holder launch tokens debited", debit);
        emit log_named_uint("holder quote tokens credited", quote);
        emit log_named_uint("swap call gas", gas);
    }

    function _recordEpoch() internal returns (EpochRecord memory epoch) {
        epoch = leash.epochRecord(key.toId(), 0);
        emit log_named_uint("epoch compliant seconds", epoch.inSecs);
        emit log_named_uint("epoch noncompliant seconds", epoch.outSecs);
        emit log_named_uint("epoch managed launch token fees", epoch.fees0);
        emit log_named_uint("epoch managed quote token fees", epoch.fees1);
    }

    function _assertCompliance(string memory label) internal {
        (bool inRange, bool deep, bool onPace, uint16 stableBps) = leash.compliance(key);
        assertTrue(inRange && deep && onPace);
        emit log_string(label);
        emit log_named_uint("mandate quote inventory share bps", stableBps);
    }

    function _close() internal {
        uint256 launchBefore = _bal(currency0, address(this));
        uint256 quoteBefore = _bal(currency1, address(this));
        leash.close(key);
        assertTrue(_m().closed);
        emit log_named_uint("treasury launch tokens from close", _bal(currency0, address(this)) - launchBefore);
        emit log_named_uint("treasury quote tokens from close", _bal(currency1, address(this)) - quoteBefore);
    }

    function _claim(address claimant, Currency currency) internal returns (uint256 paid) {
        uint256 balanceBefore = _bal(currency, claimant);
        vm.prank(claimant);
        leash.claim(currency);
        paid = _bal(currency, claimant) - balanceBefore;
    }
}
