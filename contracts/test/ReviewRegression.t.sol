// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {MarketLifecycleTest} from "./MarketLifecycle.t.sol";
import {MandateHook} from "../src/MandateHook.sol";
import {IssuerVault} from "../src/IssuerVault.sol";
import {ServiceEscrow} from "../src/ServiceEscrow.sol";
import {DemoERC20} from "../src/demo/DemoERC20.sol";
import {DemoSwapRouter} from "../src/demo/DemoSwapRouter.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

/// @notice Independently authored review tests. Target with --match-test testReview_.
contract ReviewRegressionTest is MarketLifecycleTest {
    function testReview_MixedDecimalLaunchUsesRawQuoteUnitsForCap() public {
        DemoERC20 launchToken = new DemoERC20("Launch token", "LAUNCH", 18);
        bool assetIsZero = address(launchToken) < address(quote);
        Currency launchCurrency = Currency.wrap(address(launchToken));
        Currency quoteCurrency = Currency.wrap(address(quote));
        PoolKey memory pair = PoolKey(assetIsZero ? launchCurrency : quoteCurrency,
            assetIsZero ? quoteCurrency : launchCurrency, key.fee, key.tickSpacing, key.hooks);
        // One whole launch token per whole quote token, accounting for the 12-decimal difference.
        uint160 q96 = uint160(1 << 96);
        uint160 price = assetIsZero ? q96 / 1e6 : q96 * 1e6;
        int24 center = TickMath.getTickAtSqrtPrice(price) / key.tickSpacing * key.tickSpacing;
        int24 lower = center - 6000;
        int24 upper = center + 6000;
        uint128 launchFunds = 100_000e18;
        uint128 quoteFunds = 100_000e6;
        uint128 liquidity = 100_000e12;
        IssuerVault market = new IssuerVault(manager, issuer, registry, pair, lower, upper, liquidity,
            assetIsZero ? launchFunds : quoteFunds, assetIsZero ? quoteFunds : launchFunds);
        bytes32 pool = market.poolId();
        hook.registerPool(pair, address(market), 5e6, uint64(block.timestamp + 30 days), 500, 20_000);
        ServiceEscrow service = _reviewService(market, pool, operatorA, uint64(block.timestamp));
        vm.prank(operatorA); service.acceptAgreement(0);
        launchToken.mint(issuer, launchFunds);
        quote.mint(issuer, quoteFunds);
        vm.startPrank(issuer);
        launchToken.approve(address(market), launchFunds);
        quote.approve(address(market), quoteFunds);
        market.fund(address(launchToken), launchFunds);
        market.fund(address(quote), quoteFunds);
        market.configureService(service, 0);
        market.proposeOperator(operatorA);
        vm.stopPrank();
        vm.prank(operatorA); market.acceptOperator();
        vm.prank(issuer); market.launch(price, 3000);
        vm.prank(operatorA); market.modifyPositions(_change(lower, upper, int256(uint256(liquidity))));

        launchToken.mint(trader, 6e18);
        uint256 beforeQuote = quote.balanceOf(trader);
        vm.startPrank(trader);
        launchToken.approve(address(router), 6e18);
        router.swap(pair, SwapParams(assetIsZero, 5e6, assetIsZero ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1),
            6e18, 5e6, block.timestamp);
        vm.stopPrank();
        assertApproxEqAbs(6e18 - launchToken.balanceOf(trader), 5e18, 0.05e18);
        assertEq(quote.balanceOf(trader) - beforeQuote, 5e6);
        assertEq(hook.remainingAllowance(pool), 0);
        assertEq(hook.remainingAllowance(id), 20_000e6);
    }

    function testReview_SecondRouterInheritsSpentBudgetAfterHandover() public {
        DemoSwapRouter secondRouter = new DemoSwapRouter(manager);
        _out(12_500e6);
        vm.prank(issuer); vault.activateFallback();
        assertEq(vault.operator(), operatorB);

        bool sellZero = Currency.unwrap(key.currency1) == address(quote);
        uint160 priceLimit = sellZero ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1;
        uint256 remaining = hook.remainingAllowance(id);
        assertEq(remaining, 7_500e6);
        uint256 beforeQuote = quote.balanceOf(trader);
        uint256 beforeAsset = asset.balanceOf(trader);
        vm.startPrank(trader);
        asset.approve(address(secondRouter), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(
            CustomRevert.WrappedError.selector, address(hook), IHooks.afterSwap.selector,
            abi.encodeWithSelector(MandateHook.BudgetExceeded.selector, int256(20_000e6 + 1), uint256(20_000e6)),
            abi.encodeWithSelector(Hooks.HookCallFailed.selector)
        ));
        secondRouter.swap(key, SwapParams(sellZero, int256(remaining + 1), priceLimit),
            beforeAsset, remaining + 1, block.timestamp);
        assertEq(quote.balanceOf(trader), beforeQuote);
        assertEq(asset.balanceOf(trader), beforeAsset);
        assertEq(hook.remainingAllowance(id), remaining);
        secondRouter.swap(key, SwapParams(sellZero, int256(remaining), priceLimit),
            beforeAsset, remaining, block.timestamp);
        vm.stopPrank();
        assertEq(quote.balanceOf(trader) - beforeQuote, remaining);
        assertEq(hook.remainingAllowance(id), 0);
    }

    function testReview_OperatorRemovingRangeKeepsPrincipalInIssuerVault() public {
        _out(1_000e6);
        uint256 remaining = hook.remainingAllowance(id);
        uint256 vaultAsset = asset.balanceOf(address(vault));
        uint256 vaultQuote = quote.balanceOf(address(vault));
        uint256 operatorAsset = asset.balanceOf(operatorA);
        uint256 operatorQuote = quote.balanceOf(operatorA);
        vm.prank(operatorA);
        vault.modifyPositions(_change(-6000, 6000, -int256(uint256(LIQUIDITY))));
        assertEq(vault.totalLiquidity(), 0);
        assertTrue(hook.isOperating(id));
        assertGt(asset.balanceOf(address(vault)), vaultAsset);
        assertGt(quote.balanceOf(address(vault)), vaultQuote);
        assertEq(asset.balanceOf(operatorA), operatorAsset);
        assertEq(quote.balanceOf(operatorA), operatorQuote);
        assertEq(hook.remainingAllowance(id), remaining);

        vm.prank(issuer); vault.activateFallback();
        vm.prank(operatorB);
        vault.modifyPositions(_change(-6000, 6000, int256(uint256(LIQUIDITY / 2))));
        assertEq(vault.totalLiquidity(), LIQUIDITY / 2);
        _out(1e6);
        assertEq(hook.remainingAllowance(id), remaining - 1e6);
    }

    function testReview_CuratorCannotResumeIssuerPause() public {
        vm.prank(issuer); hook.setPaused(id, true);
        vm.expectRevert(MandateHook.Unauthorized.selector);
        hook.setPaused(id, false);
    }

    function testReview_UnsupportedBudgetIsRejected() public {
        vm.prank(issuer);
        vm.expectRevert(MandateHook.BadConfiguration.selector);
        hook.setBudget(id, uint256(type(int256).max));
    }

    function testReview_AllowanceGetterHandlesLargestAdmittedBudgetAndInflow() public {
        vm.prank(issuer); hook.setBudget(id, uint256(type(uint128).max));
        _in(1e6);
        assertEq(hook.remainingAllowance(id), uint256(type(uint128).max) + 1e6);
    }

    function testReview_CuratorCanPauseAndIssuerCanResume() public {
        hook.setPaused(id, true);
        vm.expectRevert(); _out(1e6);
        vm.prank(issuer); hook.setPaused(id, false);
        _out(1e6);
        assertEq(_net(id), int256(1e6));
    }

    function testReview_LaunchRequiresAcceptedCurrentlyCoveringService() public {
        DemoERC20 token2 = new DemoERC20("Review asset", "REV", 6);
        (IssuerVault v2,) = _createVault(token2, issuer);
        vm.prank(issuer);
        vm.expectRevert(IssuerVault.NotOperating.selector);
        v2.launch(uint160(1 << 96), 3000);

        uint64 start = uint64(block.timestamp + 10);
        ServiceEscrow service = _reviewService(v2, v2.poolId(), operatorA, start);
        vm.prank(issuer); v2.configureService(service, 0);
        vm.prank(issuer); v2.proposeOperator(operatorA);
        vm.prank(operatorA);
        vm.expectRevert(IssuerVault.Unauthorized.selector);
        v2.acceptOperator();
        vm.prank(operatorA); service.acceptAgreement(0);
        vm.prank(operatorA); v2.acceptOperator();
        _reviewFundInventory(v2, token2);
        vm.prank(issuer);
        vm.expectRevert(IssuerVault.NotOperating.selector);
        v2.launch(uint160(1 << 96), 3000);
        vm.warp(start);
        vm.prank(issuer); v2.launch(uint160(1 << 96), 3000);
        assertTrue(v2.launched());
        assertEq(v2.operator(), operatorA);
    }

    function testReview_ServiceForAnotherPoolCannotAuthorizeOperator() public {
        DemoERC20 token2 = new DemoERC20("Review asset", "REV", 6);
        (IssuerVault v2,) = _createVault(token2, issuer);
        ServiceEscrow service = _reviewService(v2, id, operatorA, uint64(block.timestamp));
        vm.prank(operatorA); service.acceptAgreement(0);
        vm.prank(issuer); v2.configureService(service, 0);
        vm.prank(issuer); v2.proposeOperator(operatorA);
        vm.prank(operatorA);
        vm.expectRevert(IssuerVault.Unauthorized.selector);
        v2.acceptOperator();
    }

    function testReview_EmptyInventoryCannotLaunchAcceptedService() public {
        DemoERC20 token2 = new DemoERC20("Review asset", "REV", 6);
        (IssuerVault v2,) = _createVault(token2, issuer);
        ServiceEscrow service = _reviewService(v2, v2.poolId(), operatorA, uint64(block.timestamp));
        vm.prank(operatorA); service.acceptAgreement(0);
        vm.prank(issuer); v2.configureService(service, 0);
        vm.prank(issuer); v2.proposeOperator(operatorA);
        vm.prank(operatorA); v2.acceptOperator();
        vm.prank(issuer);
        vm.expectRevert(IssuerVault.NotOperating.selector);
        v2.launch(uint160(1 << 96), 3000);
        _reviewFundInventory(v2, token2);
        vm.prank(issuer); v2.launch(uint160(1 << 96), 3000);
        assertTrue(v2.launched());
    }

    function testReview_FallbackRotationFreezesOutgoingServiceAndConservesClaims() public {
        ServiceEscrow service = vault.serviceEscrow();
        uint256 start = vm.getBlockTimestamp();
        vm.warp(start + 6 days);
        assertEq(service.earned(0), 480e6);
        // This is an availability retainer, already earning before activation.
        assertEq(service.earned(1), 120e6);
        _out(1000e6);
        vm.prank(issuer); vault.activateFallback();
        assertEq(_net(id), int256(1000e6));
        assertEq(vault.operator(), operatorB);
        vm.prank(operatorA);
        vm.expectRevert(IssuerVault.Unauthorized.selector);
        vault.setFee(4000);
        vm.prank(operatorB); vault.setFee(4000);
        vm.warp(start + 12 days);
        assertEq(service.earned(0), 480e6);
        assertEq(service.earned(1), 240e6);
        vm.prank(issuer); vault.revokeOperator();
        assertEq(service.reserved(), 720e6);
        vm.prank(issuer); service.cancelAgreement(0);
        assertEq(service.reserved(), 720e6);
        vm.warp(start + 20 days);
        vm.prank(operatorA); assertEq(service.claim(0), 480e6);
        vm.prank(operatorB); assertEq(service.claim(1), 240e6);
        vm.prank(operatorA); assertEq(service.claim(0), 0);
        uint256 issuerBefore = quote.balanceOf(issuer);
        vm.prank(issuer); service.refundUnreserved(2280e6);
        assertEq(quote.balanceOf(issuer) - issuerBefore, 2280e6);
        assertEq(quote.balanceOf(address(service)), 0);
        assertEq(service.reserved(), 0);
        assertEq(quote.balanceOf(operatorA) + quote.balanceOf(operatorB) + 2280e6, 3000e6);
    }

    function testReview_RevocationPreservesAcceptedStandbyAndStopsCurrentAccrual() public {
        ServiceEscrow service = vault.serviceEscrow();
        uint256 start = vm.getBlockTimestamp();
        vm.warp(start + 6 days);
        vm.prank(issuer); vault.revokeOperator();
        vm.warp(start + 12 days);
        assertEq(service.earned(0), 480e6);
        assertEq(vault.fallbackOperator(), operatorB);
        vm.prank(issuer); vault.activateFallback();
        vm.prank(operatorB); vault.setFee(4000);
        _out(1000e6);
        assertEq(_net(id), int256(1000e6));
    }

    function testReview_ServiceReconfigurationCancelsSupersededPrimaryAndStandby() public {
        ServiceEscrow previous = vault.serviceEscrow();
        uint256 start = vm.getBlockTimestamp();
        vm.warp(start + 6 days);
        ServiceEscrow next = _reviewService(vault, id, operatorA, uint64(block.timestamp));
        vm.prank(issuer); vault.configureService(next, 0);
        assertEq(vault.operator(), address(0));
        assertEq(vault.fallbackOperator(), address(0));
        vm.warp(start + 12 days);
        assertEq(previous.earned(0), 480e6);
        assertEq(previous.earned(1), 120e6);
        assertEq(previous.reserved(), 600e6);
    }

    function testReview_SupersededFallbackRetainerStopsAccruing() public {
        ServiceEscrow service = vault.serviceEscrow();
        uint256 start = vm.getBlockTimestamp();
        vm.warp(start + 6 days);
        quote.mint(issuer, 1000e6);
        vm.startPrank(issuer);
        service.fund(1000e6);
        uint256 nextAgreement = service.createAgreement(id, operatorB, 1000e6, uint64(block.timestamp), uint64(block.timestamp + 30 days));
        vault.proposeFallback(operatorB, nextAgreement);
        vm.stopPrank();
        vm.prank(operatorB); service.acceptAgreement(nextAgreement);
        vm.prank(operatorB); vault.acceptFallback();
        vm.warp(start + 12 days);
        assertEq(service.earned(1), 120e6);
        assertEq(service.earned(nextAgreement), 200e6);
    }

    function testReview_FallbackCannotReuseActiveAgreement() public {
        uint256 currentAgreement = vault.serviceAgreementId();
        vm.prank(issuer);
        vm.expectRevert(IssuerVault.BadConfiguration.selector);
        vault.proposeFallback(operatorA, currentAgreement);
    }

    function testReview_PausedMarketStillPaysFixedTimeRetainerUntilCancelled() public {
        ServiceEscrow service = vault.serviceEscrow();
        uint256 start = vm.getBlockTimestamp();
        vm.prank(issuer); hook.setPaused(id, true);
        vm.warp(start + 6 days);
        assertEq(service.earned(0), 480e6);
        vm.prank(operatorA); assertEq(service.claim(0), 480e6);
        vm.prank(issuer); vault.revokeOperator();
        vm.warp(start + 12 days);
        assertEq(service.earned(0), 480e6);
    }

    function testReview_ServiceExpiryRevokesOperatorButNotPublicSwapPolicy() public {
        vm.prank(issuer); hook.extendExpiry(id, uint64(block.timestamp + 60 days));
        vm.prank(issuer); vault.proposeOperator(operatorA);
        vm.prank(operatorA); vault.acceptOperator();
        vm.warp(block.timestamp + 31 days);
        vm.prank(operatorA);
        vm.expectRevert(IssuerVault.Unauthorized.selector);
        vault.setFee(4000);
        _out(1000e6);
        assertEq(_net(id), int256(1000e6));
    }

    function testReview_ExistingTermsCanTradeAfterIssuerBudgetChange() public {
        _out(19_000e6);
        vm.prank(issuer); hook.setBudget(id, 25_000e6);
        assertTrue(vault.operatorTermsHash() != vault.termsHash());
        _out(2000e6);
        assertEq(_net(id), int256(21_000e6));
    }

    function testReview_PausedIssuerRecoveryClosesEnumeratedRebalancedPositions() public {
        _out(1000e6);
        vm.prank(operatorA); vault.modifyPositions(_change(-6000, 6000, -100_000e6));
        vm.prank(operatorA); vault.modifyPositions(_change(-5400, 6600, 100_000e6));
        assertEq(vault.getPositions().length, 2);
        vm.prank(issuer); hook.setPaused(id, true);
        vm.prank(operatorA);
        vm.expectRevert(IssuerVault.Unauthorized.selector);
        vault.closeAllPositions(0, 0);
        vm.prank(issuer);
        vm.expectRevert(IssuerVault.Slippage.selector);
        vault.closeAllPositions(1_000_000e6, 1_000_000e6);
        assertEq(vault.totalLiquidity(), LIQUIDITY);
        vm.prank(issuer); vault.closeAllPositions(0, 0);
        assertEq(vault.getPositions().length, 0);
        assertEq(vault.totalLiquidity(), 0);
        assertEq(_net(id), int256(1000e6));
        assertGt(quote.balanceOf(address(vault)), 98_999e6);
    }

    function testReview_LiquidityConfigurationFitsSingleCallRecovery() public {
        vm.expectRevert(IssuerVault.BadConfiguration.selector);
        new IssuerVault(manager, issuer, registry, key, -12_000, 12_000, type(uint128).max, 100_000e6, 100_000e6);
    }

    function _reviewService(IssuerVault ownerVault, bytes32 mandate, address provider, uint64 start) internal returns (ServiceEscrow service) {
        service = new ServiceEscrow(issuer, address(quote));
        quote.mint(issuer, 1000e6);
        vm.startPrank(issuer);
        quote.approve(address(service), type(uint256).max);
        service.fund(1000e6);
        service.setController(address(ownerVault));
        service.createAgreement(mandate, provider, 1000e6, start, start + 30 days);
        vm.stopPrank();
    }

    function _reviewFundInventory(IssuerVault v, DemoERC20 token) internal {
        token.mint(issuer, 100_000e6);
        quote.mint(issuer, 100_000e6);
        vm.startPrank(issuer);
        token.approve(address(v), type(uint256).max);
        quote.approve(address(v), type(uint256).max);
        v.fund(address(token), 100_000e6);
        v.fund(address(quote), 100_000e6);
        vm.stopPrank();
    }
}
