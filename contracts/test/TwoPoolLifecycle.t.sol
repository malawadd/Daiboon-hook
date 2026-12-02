// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {Pool} from "@uniswap/v4-core/src/libraries/Pool.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {TransientStateLibrary} from "@uniswap/v4-core/src/libraries/TransientStateLibrary.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {IssuerVault} from "../src/IssuerVault.sol";
import {MandateHook} from "../src/MandateHook.sol";
import {OperatorRegistry} from "../src/OperatorRegistry.sol";
import {ServiceEscrow} from "../src/ServiceEscrow.sol";
import {DemoERC20} from "../src/demo/DemoERC20.sol";
import {DemoSwapRouter} from "../src/demo/DemoSwapRouter.sol";
import {HookFactory} from "../src/demo/HookFactory.sol";

/// @dev Each fuzz input drives a complete stateful sequence with mandatory coverage checkpoints.
/// The model reconciles token units and service vesting. The hook has no reference price.
contract TwoPoolLifecycleTest is Test {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    using TransientStateLibrary for IPoolManager;

    uint256 private constant START = 1_800_000_000;
    uint256 private constant SERVICE_END = START + 20 days;
    uint256 private constant INVENTORY = 100_000e6;
    uint256 private constant TRADER_FUNDS = 1_000_000e6;
    uint256 private constant SERVICE_FUNDS = 3300e6;
    uint128 private constant BASE_LIQUIDITY = 300_000e6;
    uint24 private constant ASSET_PROTOCOL_PIPS = 419;
    bytes32 private constant FLOW_ACCOUNTED = keccak256("FlowAccounted(bytes32,int256,uint256,int256)");

    event SwapCallGas(bool quoteFirst, bool quoteOut, bool exactIn, uint256 gasUsed);

    struct AgreementModel {
        uint256 total;
        uint256 paid;
        uint256 settledAt;
    }

    struct TradeBalances {
        uint256 traderQuote;
        uint256 traderAsset;
        uint256 protocolQuote;
        uint256 protocolAsset;
    }

    struct Market {
        PoolKey key;
        DemoERC20 asset;
        IssuerVault vault;
        ServiceEscrow service;
        address issuer;
        address primary;
        address standby;
        address trader;
        uint64 expiry;
        uint24 quoteProtocolPips;
        uint24 fee;
        uint128 baseLiquidity;
        uint128 extraLiquidity;
        uint256 budget;
        bool paused;
        uint256 epoch;
        uint256 nonce;
        address active;
        address acceptedStandby;
        int256 traderQuoteDelta;
        int256 traderAssetDelta;
        int256 poolQuote;
        int256 poolAsset;
        uint256 protocolQuote;
        uint256 protocolAsset;
        uint256 recoveredQuote;
        uint256 recoveredAsset;
        uint256 serviceRefund;
        uint256 outSwaps;
        uint256 inSwaps;
        AgreementModel[2] agreements;
    }

    PoolManager private canonicalManager;
    IPoolManager private manager;
    OperatorRegistry private registry;
    MandateHook private hook;
    DemoERC20 private quote;
    DemoSwapRouter private router;
    Market[2] private markets;

    function setUp() public {
        vm.warp(START);
        canonicalManager = new PoolManager(address(this));
        manager = IPoolManager(address(canonicalManager));
        canonicalManager.setProtocolFeeController(address(this));
        registry = new OperatorRegistry(address(this));
        router = new DemoSwapRouter(manager);

        // A shared quote with both currency orderings exercises both v4 delta legs.
        DemoERC20[3] memory tokens;
        for (uint256 i; i < 3; ++i) {
            tokens[i] = new DemoERC20("Lifecycle Token", "LOCAL", 6);
        }
        for (uint256 i; i < 2; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                if (address(tokens[j]) < address(tokens[i])) (tokens[i], tokens[j]) = (tokens[j], tokens[i]);
            }
        }
        quote = tokens[1];
        hook = _deployHook();
        _setUpMarket(0, tokens[0]);
        _setUpMarket(1, tokens[2]);
        _checkAll();
    }

    function testFuzz_GeneratedTwoPoolLifecycle(uint256 seed) public {
        uint256 first = seed % 2;
        uint256 other = 1 - first;
        for (uint256 i; i < 6; ++i) {
            _trade(markets[(first + i) % 2], true, 1000e6 + _draw(seed, i) % 500e6);
        }
        _boundary(markets[first], 500e6 + _draw(seed, 6) % 500e6);
        _boundary(markets[other], 500e6 + _draw(seed, 7) % 500e6);
        _warp(START + 1 days + _draw(seed, 8) % 2 days);
        _generatedActions(seed, 10);

        _warp(START + 4 days + _draw(seed, 9) % 2 days);
        _handoff(markets[first], true);
        _setPause(markets[other], true);
        _rejectUnavailable(markets[other]);
        _rejectFee(markets[other], markets[other].active, MandateHook.Unavailable.selector);
        _trade(markets[first], true, 300e6);
        _trade(markets[first], false, 600e6);
        _warp(START + 8 days + _draw(seed, 34) % 2 days);
        _claim(markets[other], 0);
        _claim(markets[other], 1);
        _setPause(markets[other], false);
        _handoff(markets[other], false);
        _generatedActions(seed, 40);

        _warp(SERVICE_END);
        _stopOperating(markets[first]);
        _stopOperating(markets[other]);
        _setPause(markets[first], true);
        _rejectUnavailable(markets[first]);
        _recover(markets[first]);

        // The remaining pool can settle after the first issuer exits the shared manager.
        _trade(markets[other], true, 500e6);
        _trade(markets[other], false, 500e6);
        _warp(markets[other].expiry);
        _rejectUnavailable(markets[other]);
        _recover(markets[other]);

        _warp(START + 60 days);
        _finishService(markets[first]);
        _finishService(markets[other]);
    }

    function test_CallbackReceiptsAndRollbackAcrossBothTokenOrders() public {
        for (uint256 i; i < 2; ++i) {
            _checkFlowReceipt(markets[0], true, true);
            _checkFlowReceipt(markets[1], false, false);
            _checkFlowReceipt(markets[0], false, true);
            _checkFlowReceipt(markets[1], true, false);
            _checkFlowReceipt(markets[0], true, false);
            _checkFlowReceipt(markets[1], false, true);
            _checkFlowReceipt(markets[0], false, false);
            _checkFlowReceipt(markets[1], true, true);
        }

        for (uint256 i; i < 2; ++i) {
            Market storage m = markets[i];
            _rejectInvalidPriceLimit(m);
            _rejectRouterSlippage(m);
            _rejectBudget(m, hook.remainingAllowance(_id(m)) + 1);
            _checkFlowReceipt(m, false, true);

            // A nonzero global quote counter must not be mistaken for a per-swap fee.
            assertGt(manager.protocolFeesAccrued(Currency.wrap(address(quote))), 0);
            canonicalManager.setProtocolFee(m.key, i == 0 ? ASSET_PROTOCOL_PIPS : ASSET_PROTOCOL_PIPS << 12);
            m.quoteProtocolPips = 0;
            _checkFlowReceipt(m, false, false);
            _checkFlowReceipt(m, true, true);
        }
    }

    function test_CallbackScratchRejectsOutOfOrderCallsAndIsPerPool() public {
        PoolKey memory first = markets[0].key;
        PoolKey memory second = markets[1].key;
        SwapParams memory firstParams = _params(markets[0], false, 300e6);
        SwapParams memory secondParams = _params(markets[1], false, 300e6);
        BalanceDelta zeroDelta = BalanceDelta.wrap(0);
        vm.expectRevert(MandateHook.Unauthorized.selector);
        hook.beforeSwap(address(this), first, firstParams, "");
        vm.expectRevert(MandateHook.Unauthorized.selector);
        hook.afterSwap(address(this), first, firstParams, zeroDelta, "");

        vm.startPrank(address(manager));
        vm.expectRevert(MandateHook.Unavailable.selector);
        hook.afterSwap(address(this), first, firstParams, zeroDelta, "");
        hook.beforeSwap(address(this), first, firstParams, "");
        vm.expectRevert(MandateHook.Unavailable.selector);
        hook.beforeSwap(address(this), first, firstParams, "");

        hook.beforeSwap(address(this), second, secondParams, "");
        hook.afterSwap(address(this), second, secondParams, zeroDelta, "");
        vm.expectRevert(MandateHook.Unavailable.selector);
        hook.afterSwap(address(this), second, secondParams, zeroDelta, "");
        hook.afterSwap(address(this), first, firstParams, zeroDelta, "");
        vm.stopPrank();
        _checkAll();
    }

    function _deployHook() private returns (MandateHook) {
        HookFactory factory = new HookFactory();
        bytes memory creation = abi.encodePacked(
            _hookCreationCode(), abi.encode(manager, address(this), Currency.wrap(address(quote)))
        );
        bytes32 initHash = keccak256(creation);
        bytes32 salt;
        for (uint256 i;; ++i) {
            salt = bytes32(i);
            address predicted =
                address(uint160(uint256(keccak256(abi.encodePacked(hex"ff", address(factory), salt, initHash)))));
            if (uint160(predicted) & 0x3fff == 0x2ac0) break;
        }
        return MandateHook(factory.deploy(salt, creation));
    }

    function _hookCreationCode() internal pure virtual returns (bytes memory) {
        return type(MandateHook).creationCode;
    }

    function _setUpMarket(uint256 index, DemoERC20 asset) private {
        Market storage m = markets[index];
        m.asset = asset;
        m.issuer = address(uint160(0x1001 + index));
        m.primary = address(uint160(0x2001 + index));
        m.standby = address(uint160(0x3001 + index));
        m.trader = address(uint160(0x4001 + index));
        m.budget = (25_000 + 5000 * index) * 1e6;
        m.expiry = uint64(START + (30 + 2 * index) * 1 days);
        m.fee = 3000;
        m.quoteProtocolPips = index == 0 ? 733 : 877;
        m.agreements[0].total = (2400 + 100 * index) * 1e6;
        m.agreements[1].total = (600 + 50 * index) * 1e6;
        registry.setApproved(m.primary, true);
        registry.setApproved(m.standby, true);

        Currency baseCurrency = Currency.wrap(address(asset));
        Currency quoteCurrency = Currency.wrap(address(quote));
        (Currency c0, Currency c1) = index == 0 ? (baseCurrency, quoteCurrency) : (quoteCurrency, baseCurrency);
        m.key = PoolKey(c0, c1, LPFeeLibrary.DYNAMIC_FEE_FLAG, 60, IHooks(address(hook)));
        m.vault = new IssuerVault(manager, m.issuer, registry, m.key, -12_000, 12_000, 400_000e6, 100_000e6, 100_000e6);
        m.service = new ServiceEscrow(m.issuer, address(quote));
        bytes32 id = _id(m);
        hook.registerPool(m.key, address(m.vault), m.budget, m.expiry, 500, 20_000);

        asset.mint(m.issuer, INVENTORY);
        quote.mint(m.issuer, INVENTORY + SERVICE_FUNDS);
        vm.startPrank(m.issuer);
        asset.approve(address(m.vault), INVENTORY);
        quote.approve(address(m.vault), INVENTORY);
        m.vault.fund(address(asset), INVENTORY);
        m.vault.fund(address(quote), INVENTORY);
        quote.approve(address(m.service), SERVICE_FUNDS);
        m.service.fund(SERVICE_FUNDS);
        m.service.setController(address(m.vault));
        m.service.createAgreement(id, m.primary, m.agreements[0].total, uint64(START), uint64(SERVICE_END));
        m.service.createAgreement(id, m.standby, m.agreements[1].total, uint64(START), uint64(SERVICE_END));
        m.vault.configureService(m.service, 0);
        vm.stopPrank();
        vm.prank(m.primary);
        m.service.acceptAgreement(0);
        vm.prank(m.standby);
        m.service.acceptAgreement(1);
        _acceptTerms(m);
        vm.prank(m.issuer);
        m.vault.launch(uint160(1 << 96), m.fee);
        uint24 pips = index == 0
            ? ASSET_PROTOCOL_PIPS | (m.quoteProtocolPips << 12)
            : m.quoteProtocolPips | (ASSET_PROTOCOL_PIPS << 12);
        canonicalManager.setProtocolFee(m.key, pips);
        _modify(m, false, int256(uint256(BASE_LIQUIDITY)));
        _modify(m, true, 8000e6);

        asset.mint(m.trader, TRADER_FUNDS);
        quote.mint(m.trader, TRADER_FUNDS);
        vm.startPrank(m.trader);
        asset.approve(address(router), type(uint256).max);
        quote.approve(address(router), type(uint256).max);
        vm.stopPrank();
    }

    function _boundary(Market storage m, uint256 headroom) private {
        assertGe(_net(m), 3000e6, "one-way flow was too small");
        Market storage other = _other(m);
        bytes32 untouched = _fingerprint(other);
        vm.prank(other.issuer);
        vm.expectRevert(MandateHook.Unauthorized.selector);
        hook.setBudget(_id(m), m.budget + 1);
        _rejectFee(m, other.primary, IssuerVault.Unauthorized.selector);
        vm.prank(m.primary);
        vm.expectRevert(IssuerVault.Unauthorized.selector);
        m.vault.withdraw(address(quote), 1, m.primary);
        vm.prank(m.issuer);
        vm.expectRevert(MandateHook.BadConfiguration.selector);
        hook.setBudget(_id(m), uint256(_net(m)) - 1);

        _setBudget(m, uint256(_net(m)) + headroom);
        _rejectFee(m, m.primary, IssuerVault.Unauthorized.selector);
        vm.prank(m.issuer);
        vm.expectRevert(IssuerVault.Unauthorized.selector);
        m.vault.activateFallback();
        _rejectBudget(m, headroom + 1);
        _trade(m, true, headroom);
        assertEq(hook.remainingAllowance(_id(m)), 0, "budget did not bind");
        _rejectBudget(m, 1e6);
        _trade(m, false, 1000e6);
        _trade(m, true, 500e6);
        _rejectRouterSlippage(m);
        _trade(m, false, uint256(_net(m)) + 1500e6);
        assertLt(_net(m), 0, "counterflow failed to create net incoming credit");
        assertGt(hook.remainingAllowance(_id(m)), m.budget);
        _setBudget(m, m.budget + 32_000e6);
        _acceptTerms(m);
        assertEq(_fingerprint(other), untouched, "policy changed the other pool");
        _checkAll();
    }

    function _setBudget(Market storage m, uint256 value) private {
        vm.prank(m.issuer);
        hook.setBudget(_id(m), value);
        m.budget = value;
        _checkAll();
    }

    function _acceptTerms(Market storage m) private {
        vm.startPrank(m.issuer);
        m.vault.proposeOperator(m.primary);
        m.vault.proposeFallback(m.standby, 1);
        vm.stopPrank();
        vm.prank(m.primary);
        m.vault.acceptOperator();
        vm.prank(m.standby);
        m.vault.acceptFallback();
        m.active = m.primary;
        m.acceptedStandby = m.standby;
        ++m.epoch;
        assertEq(m.vault.operatorTermsHash(), m.vault.termsHash());
    }

    function _generatedActions(uint256 seed, uint256 offset) private {
        for (uint256 i; i < 16; ++i) {
            uint256 random = _draw(seed, offset + i);
            vm.warp(_now() + 1 minutes + (random >> 64) % 15 minutes);
            Market storage m = markets[random % 2];
            uint256 action = (random >> 8) % 6;
            uint256 amount = 100e6 + (random >> 16) % 800e6;
            bytes32 untouched = _fingerprint(_other(m));
            if (action < 2) _trade(m, action == 0, amount);
            else if (action == 2) _planFee(m, uint24(500 + (random >> 16) % 8501));
            else if (action == 3) _modify(m, true, int256(amount));
            else if (action == 4) _modify(m, true, -int256(amount / 3));
            else _claim(m, (random >> 32) % 2);
            assertEq(_fingerprint(_other(m)), untouched, "generated action changed the other pool");
            _checkAll();
        }
    }

    function _handoff(Market storage m, bool revokeFirst) private {
        bytes32 untouched = _fingerprint(_other(m));
        _rejectFee(m, m.standby, IssuerVault.Unauthorized.selector);
        registry.setApproved(m.primary, false);
        _rejectFee(m, m.primary, IssuerVault.Unauthorized.selector);
        _trade(m, false, 200e6);
        registry.setApproved(m.primary, true);
        _planFee(m, 3500);
        uint64 oldEpoch = uint64(m.epoch);
        bytes32 oldTerms = m.vault.termsHash();
        if (revokeFirst) _revoke(m);
        vm.prank(m.issuer);
        m.vault.activateFallback();
        _cancel(m, 0);
        m.active = m.standby;
        m.acceptedStandby = address(0);
        ++m.epoch;
        assertEq(m.vault.serviceAgreementId(), 1);
        assertEq(m.vault.operatorTermsHash(), m.vault.termsHash());
        _rejectFee(m, m.primary, IssuerVault.Unauthorized.selector);
        IssuerVault.PositionChange[] memory noChanges = new IssuerVault.PositionChange[](0);
        vm.prank(m.standby);
        vm.expectRevert(IssuerVault.NotOperating.selector);
        m.vault.executePlan(bytes32("old terms"), oldEpoch, oldTerms, uint64(_now()), uint64(m.nonce), 4000, noChanges);
        _planFee(m, 4500);
        _modify(m, true, 2000e6);
        _claim(m, 0);
        assertEq(_fingerprint(_other(m)), untouched, "handoff changed the other pool");
        _checkAll();
    }

    function _stopOperating(Market storage m) private {
        _rejectFee(m, m.standby, IssuerVault.Unauthorized.selector);
        _trade(m, false, 600e6);
        _revoke(m);
        _trade(m, true, 300e6);
        _checkAll();
    }

    function _revoke(Market storage m) private {
        vm.prank(m.issuer);
        m.vault.revokeOperator();
        _cancel(m, m.active == m.primary ? 0 : 1);
        m.active = address(0);
        ++m.epoch;
    }

    function _setPause(Market storage m, bool value) private {
        bytes32 untouched = _fingerprint(_other(m));
        vm.prank(m.issuer);
        hook.setPaused(_id(m), value);
        m.paused = value;
        assertEq(_fingerprint(_other(m)), untouched, "pause changed the other pool");
        _checkAll();
    }

    function _planFee(Market storage m, uint24 value) private {
        IssuerVault.PositionChange[] memory noChanges = new IssuerVault.PositionChange[](0);
        bytes32 terms = m.vault.termsHash();
        vm.prank(m.active);
        m.vault.executePlan(bytes32("fee"), uint64(m.epoch), terms, uint64(_now()), uint64(m.nonce), value, noChanges);
        ++m.nonce;
        m.fee = value;
    }

    function _modify(Market storage m, bool extra, int256 liquidity) private {
        int24 tick = extra ? int24(12_000) : int24(6000);
        IssuerVault.PositionChange[] memory changes = new IssuerVault.PositionChange[](1);
        changes[0] = IssuerVault.PositionChange(-tick, tick, liquidity, INVENTORY, INVENTORY, 0, 0);
        uint256 quoteBefore = quote.balanceOf(address(m.vault));
        uint256 assetBefore = m.asset.balanceOf(address(m.vault));
        vm.prank(m.active);
        m.vault.modifyPositions(changes);
        _recordVaultSettlement(m, quoteBefore, assetBefore);
        if (extra) m.extraLiquidity = uint128(uint256(int256(uint256(m.extraLiquidity)) + liquidity));
        else m.baseLiquidity = uint128(uint256(int256(uint256(m.baseLiquidity)) + liquidity));
    }

    function _trade(Market storage m, bool quoteOut, uint256 amount) private {
        _trade(m, quoteOut, !quoteOut, amount);
    }

    function _trade(Market storage m, bool quoteOut, bool exactIn, uint256 amount)
        private returns (uint256 gasUsed)
    {
        bytes32 untouched = _fingerprint(_other(m));
        (uint160 priceBefore,,,) = manager.getSlot0(m.key.toId());
        TradeBalances memory balancesBefore = _tradeBalances(m);
        BalanceDelta result;
        (result, gasUsed) = _executeTrade(m, quoteOut, exactIn, amount);
        TradeBalances memory balancesAfter = _tradeBalances(m);
        int256 quoteDelta = int256(balancesAfter.traderQuote) - int256(balancesBefore.traderQuote);
        int256 assetDelta = int256(balancesAfter.traderAsset) - int256(balancesBefore.traderAsset);
        uint256 quoteFee = balancesAfter.protocolQuote - balancesBefore.protocolQuote;
        uint256 assetFee = balancesAfter.protocolAsset - balancesBefore.protocolAsset;
        if (quoteOut) {
            assertGt(quoteDelta, 0, "quote output");
            assertLt(assetDelta, 0, "asset input");
            if (exactIn) assertEq(assetDelta, -int256(amount), "exact asset input");
            else assertEq(quoteDelta, int256(amount), "exact quote output");
            assertEq(quoteFee, 0, "protocol paid in wrong currency");
            _checkProtocolFee(assetFee, uint256(-assetDelta), ASSET_PROTOCOL_PIPS);
            ++m.outSwaps;
        } else {
            assertLt(quoteDelta, 0, "quote input");
            assertGt(assetDelta, 0, "asset output");
            if (exactIn) assertEq(quoteDelta, -int256(amount), "exact quote input");
            else assertEq(assetDelta, int256(amount), "exact asset output");
            assertEq(assetFee, 0, "protocol paid in wrong currency");
            _checkProtocolFee(quoteFee, uint256(-quoteDelta), m.quoteProtocolPips);
            ++m.inSwaps;
        }
        bool quoteFirst = m.key.currency0 == Currency.wrap(address(quote));
        assertEq(quoteDelta, quoteFirst ? result.amount0() : result.amount1(), "router quote settlement");
        assertEq(assetDelta, quoteFirst ? result.amount1() : result.amount0(), "router asset settlement");
        (uint160 priceAfter, int24 tick,,) = manager.getSlot0(m.key.toId());
        if (quoteOut != quoteFirst) assertLt(priceAfter, priceBefore);
        else assertGt(priceAfter, priceBefore);
        assertGt(tick, -6000);
        assertLt(tick, 6000);
        m.traderQuoteDelta += quoteDelta;
        m.traderAssetDelta += assetDelta;
        m.poolQuote -= quoteDelta + int256(quoteFee);
        m.poolAsset -= assetDelta + int256(assetFee);
        m.protocolQuote += quoteFee;
        m.protocolAsset += assetFee;
        assertEq(_fingerprint(_other(m)), untouched, "trade changed the other pool");
        _checkAll();
    }

    function _tradeBalances(Market storage m) private view returns (TradeBalances memory) {
        return TradeBalances(
            quote.balanceOf(m.trader),
            m.asset.balanceOf(m.trader),
            manager.protocolFeesAccrued(Currency.wrap(address(quote))),
            manager.protocolFeesAccrued(Currency.wrap(address(m.asset)))
        );
    }

    function _executeTrade(Market storage m, bool quoteOut, bool exactIn, uint256 amount)
        private returns (BalanceDelta result, uint256 gasUsed)
    {
        SwapParams memory params = _params(m, quoteOut, amount);
        params.amountSpecified = exactIn ? -int256(amount) : int256(amount);
        uint256 maxInput = exactIn ? amount : 2 * amount;
        uint256 minOutput = exactIn ? amount / 2 : amount;
        uint256 deadline = _now();
        vm.prank(m.trader);
        uint256 gasBefore = gasleft();
        result = router.swap(m.key, params, maxInput, minOutput, deadline);
        gasUsed = gasBefore - gasleft();
    }

    function _checkProtocolFee(uint256 actual, uint256 input, uint256 pips) private pure {
        if (pips == 0) {
            assertEq(actual, 0, "disabled protocol fee accrued");
            return;
        }
        uint256 aggregate = input * pips / 1_000_000;
        // Trades stay inside the active ranges. At most one bitmap boundary can split fee rounding.
        assertGt(actual, 0, "protocol fee did not accrue");
        assertLe(actual, aggregate, "protocol fee exceeds gross-input share");
        assertLe(aggregate - actual, 1, "protocol fee below gross-input share");
    }

    function _checkFlowReceipt(Market storage m, bool quoteOut, bool exactIn) private {
        int256 quoteBefore = m.traderQuoteDelta;
        uint256 protocolBefore = m.protocolQuote;
        vm.recordLogs();
        uint256 gasUsed = _trade(m, quoteOut, exactIn, 300e6);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 flowCount;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(hook) || logs[i].topics[0] != FLOW_ACCOUNTED) continue;
            assertEq(logs[i].topics.length, 2);
            assertEq(logs[i].topics[1], _id(m));
            (int256 quoteDelta, uint256 protocolFee, int256 netOutflow) =
                abi.decode(logs[i].data, (int256, uint256, int256));
            assertEq(quoteDelta, m.traderQuoteDelta - quoteBefore, "receipt quote delta");
            assertEq(protocolFee, m.protocolQuote - protocolBefore, "receipt quote protocol fee");
            assertEq(netOutflow, _net(m), "receipt net outflow");
            ++flowCount;
        }
        assertEq(flowCount, 1, "expected one flow receipt per completed swap");
        emit SwapCallGas(m.key.currency0 == Currency.wrap(address(quote)), quoteOut, exactIn, gasUsed);
    }

    function _rejectInvalidPriceLimit(Market storage m) private {
        bytes32 beforeState = _fingerprint(m);
        SwapParams memory params = _params(m, false, 300e6);
        (uint160 price,,,) = manager.getSlot0(m.key.toId());
        params.sqrtPriceLimitX96 = price;
        vm.prank(m.trader);
        vm.expectRevert(abi.encodeWithSelector(Pool.PriceLimitAlreadyExceeded.selector, price, price));
        router.swap(m.key, params, 300e6, 1, _now());
        assertEq(_fingerprint(m), beforeState, "invalid price limit changed pool state");
        _checkAll();
    }

    function _rejectBudget(Market storage m, uint256 amount) private {
        _rejectSwap(
            m,
            true,
            amount,
            amount,
            _wrapped(
                IHooks.afterSwap.selector,
                abi.encodeWithSelector(MandateHook.BudgetExceeded.selector, _net(m) + int256(amount), m.budget)
            )
        );
    }

    function _rejectUnavailable(Market storage m) private {
        _rejectSwap(
            m,
            true,
            1e6,
            1e6,
            _wrapped(IHooks.beforeSwap.selector, abi.encodeWithSelector(MandateHook.Unavailable.selector))
        );
    }

    function _rejectRouterSlippage(Market storage m) private {
        _rejectSwap(m, false, 10e6, INVENTORY, abi.encodeWithSelector(DemoSwapRouter.Slippage.selector));
    }

    function _rejectSwap(Market storage m, bool quoteOut, uint256 amount, uint256 minOutput, bytes memory reason)
        private
    {
        bytes32 beforeState = _fingerprint(m);
        bytes32 untouched = _fingerprint(_other(m));
        vm.prank(m.trader);
        vm.expectRevert(reason);
        router.swap(m.key, _params(m, quoteOut, amount), 2 * amount, minOutput, _now());
        assertEq(_fingerprint(m), beforeState, "swap rejection changed pool state");
        assertEq(_fingerprint(_other(m)), untouched, "swap rejection changed other pool state");
        _checkAll();
    }

    function _rejectFee(Market storage m, address caller, bytes4 reason) private {
        vm.prank(caller);
        vm.expectRevert(reason);
        m.vault.setFee(6000);
    }

    function _recover(Market storage m) private {
        bytes32 untouched = _fingerprint(_other(m));
        assertGe(m.outSwaps, 7, "insufficient quote-out progress");
        assertGe(m.inSwaps, 5, "insufficient counterflow progress");
        assertEq(m.active, address(0));
        assertGt(m.baseLiquidity, 0);
        assertGt(m.extraLiquidity, 0);
        bytes32 beforeState = _fingerprint(m);
        vm.prank(m.standby);
        vm.expectRevert(IssuerVault.Unauthorized.selector);
        m.vault.closeAllPositions(0, 0);
        vm.prank(m.issuer);
        vm.expectRevert(IssuerVault.Slippage.selector);
        m.vault.closeAllPositions(type(uint128).max, type(uint128).max);
        assertEq(_fingerprint(m), beforeState, "failed recovery changed state");
        _checkAll();

        uint256 quoteBefore = quote.balanceOf(address(m.vault));
        uint256 assetBefore = m.asset.balanceOf(address(m.vault));
        vm.startPrank(m.issuer);
        m.vault.closeAllPositions(1, 1);
        _recordVaultSettlement(m, quoteBefore, assetBefore);
        m.baseLiquidity = 0;
        m.extraLiquidity = 0;
        m.recoveredQuote = quote.balanceOf(address(m.vault));
        m.recoveredAsset = m.asset.balanceOf(address(m.vault));
        m.vault.withdraw(address(quote), m.recoveredQuote, m.issuer);
        m.vault.withdraw(address(m.asset), m.recoveredAsset, m.issuer);
        vm.stopPrank();
        assertEq(quote.balanceOf(address(m.vault)), 0);
        assertEq(m.asset.balanceOf(address(m.vault)), 0);
        assertGt(m.recoveredQuote, 50_000e6);
        assertGt(m.recoveredAsset, 50_000e6);
        assertLe(m.poolQuote, 128, "unrecovered quote beyond rounding dust");
        assertLe(m.poolAsset, 128, "unrecovered asset beyond rounding dust");
        assertEq(_fingerprint(_other(m)), untouched, "recovery changed the other pool");
        _checkAll();
    }

    function _recordVaultSettlement(Market storage m, uint256 quoteBefore, uint256 assetBefore) private {
        m.poolQuote += int256(quoteBefore) - int256(quote.balanceOf(address(m.vault)));
        m.poolAsset += int256(assetBefore) - int256(m.asset.balanceOf(address(m.vault)));
    }

    function _claim(Market storage m, uint256 agreement) private {
        AgreementModel storage a = m.agreements[agreement];
        address provider = agreement == 0 ? m.primary : m.standby;
        uint256 expected = _vested(a) - a.paid;
        uint256 beforeBalance = quote.balanceOf(provider);
        vm.prank(provider);
        assertEq(m.service.claim(agreement), expected, "claim amount");
        assertEq(quote.balanceOf(provider) - beforeBalance, expected, "provider token receipt");
        a.paid += expected;
        _checkAll();
    }

    function _finishService(Market storage m) private {
        _claim(m, 0);
        _claim(m, 1);
        _claim(m, 0);
        _claim(m, 1);
        assertGt(m.agreements[0].paid, 0, "primary did not vest");
        assertLt(m.agreements[0].paid, m.agreements[0].total, "primary retained unearned service pay");
        assertEq(m.agreements[1].paid, m.agreements[1].total, "standby full-service compensation");
        m.serviceRefund = SERVICE_FUNDS - m.agreements[0].paid - m.agreements[1].paid;
        vm.prank(m.issuer);
        m.service.refundUnreserved(m.serviceRefund);
        assertGt(m.serviceRefund, 0);
        assertEq(quote.balanceOf(address(m.service)), 0);
        assertEq(m.service.reserved(), 0);
        _checkAll();
    }

    function _checkAll() private view {
        Market storage a = markets[0];
        Market storage b = markets[1];
        _checkMarket(a);
        _checkMarket(b);
        assertEq(
            quote.balanceOf(address(manager)),
            uint256(a.poolQuote + b.poolQuote) + a.protocolQuote + b.protocolQuote,
            "shared manager quote settlement"
        );
        assertEq(
            manager.protocolFeesAccrued(Currency.wrap(address(quote))),
            a.protocolQuote + b.protocolQuote,
            "shared quote protocol fees"
        );
        assertFalse(manager.isUnlocked(), "manager remained unlocked");
        assertEq(manager.getNonzeroDeltaCount(), 0, "manager left unsettled currency deltas");
    }

    function _checkMarket(Market storage m) private view {
        bytes32 id = _id(m);
        PoolId poolId = m.key.toId();
        (address issuer, address vault, uint256 budget, int256 net, uint64 expiry,,, bool initialized, bool paused) =
            hook.policies(id);
        assertEq(issuer, m.issuer);
        assertEq(vault, address(m.vault));
        assertTrue(initialized);
        assertEq(paused, m.paused);
        assertEq(expiry, m.expiry);
        assertEq(budget, m.budget);
        assertEq(net, _net(m), "hook ledger versus ERC20 trader flow and protocol accrual");
        assertLe(net, int256(m.budget), "net outflow exceeds mandate");
        assertEq(hook.remainingAllowance(id), uint256(int256(m.budget) - _net(m)), "remaining quote allowance");
        assertEq(hook.isOperating(id), !m.paused && _now() < m.expiry);
        (,,, uint24 fee) = manager.getSlot0(poolId);
        assertEq(fee, m.fee);
        assertEq(m.vault.operator(), m.active);
        assertEq(m.vault.fallbackOperator(), m.acceptedStandby);
        assertEq(m.vault.operatorEpoch(), m.epoch);
        assertEq(m.vault.planNonce(), m.nonce);
        assertEq(m.vault.totalLiquidity(), m.baseLiquidity + m.extraLiquidity);
        assertEq(m.vault.positionCount(), m.baseLiquidity == 0 ? 0 : 2);
        assertEq(manager.getLiquidity(poolId), m.baseLiquidity + m.extraLiquidity);
        _checkPosition(m, 6000, m.baseLiquidity);
        _checkPosition(m, 12_000, m.extraLiquidity);
        _checkFunds(m);
    }

    function _checkPosition(Market storage m, int24 tick, uint128 expected) private view {
        (uint128 coreLiquidity,,) = manager.getPositionInfo(m.key.toId(), address(m.vault), -tick, tick, bytes32(0));
        assertEq(coreLiquidity, expected, "canonical position liquidity");
        assertEq(m.vault.positionLiquidity(keccak256(abi.encode(-tick, tick))), expected, "vault position liquidity");
    }

    function _checkFunds(Market storage m) private view {
        uint256 reserved;
        uint256 paid;
        for (uint256 i; i < 2; ++i) {
            AgreementModel storage a = m.agreements[i];
            uint256 vested = _vested(a);
            assertEq(m.service.earned(i), vested, "service vesting");
            assertEq(quote.balanceOf(i == 0 ? m.primary : m.standby), a.paid, "provider received unrelated funds");
            reserved += (a.settledAt == 0 ? a.total : vested) - a.paid;
            paid += a.paid;
        }
        assertEq(m.service.reserved(), reserved, "service reserve liability");
        assertEq(quote.balanceOf(address(m.service)), SERVICE_FUNDS - paid - m.serviceRefund, "service custody");
        assertEq(quote.balanceOf(m.issuer), m.recoveredQuote + m.serviceRefund, "issuer quote receipts");
        assertEq(m.asset.balanceOf(m.issuer), m.recoveredAsset, "issuer asset receipts");
        assertEq(int256(quote.balanceOf(m.trader)), int256(TRADER_FUNDS) + m.traderQuoteDelta, "trader quote balance");
        assertEq(int256(m.asset.balanceOf(m.trader)), int256(TRADER_FUNDS) + m.traderAssetDelta, "trader asset balance");
        assertEq(manager.protocolFeesAccrued(Currency.wrap(address(m.asset))), m.protocolAsset, "asset protocol fees");
        assertGe(m.poolAsset, 0);
        assertGe(m.poolQuote, 0);
        assertEq(
            m.asset.balanceOf(address(manager)), uint256(m.poolAsset) + m.protocolAsset, "manager asset settlement"
        );
        assertEq(
            int256(quote.balanceOf(address(m.vault)) + m.recoveredQuote) + m.poolQuote + _net(m),
            int256(INVENTORY),
            "issuer quote inventory conservation"
        );
        assertEq(
            int256(m.asset.balanceOf(address(m.vault)) + m.recoveredAsset + m.protocolAsset) + m.poolAsset
                + m.traderAssetDelta,
            int256(INVENTORY),
            "issuer asset inventory conservation"
        );
    }

    function _fingerprint(Market storage m) private view returns (bytes32) {
        (uint160 price, int24 tick, uint24 protocolFee, uint24 fee) = manager.getSlot0(m.key.toId());
        (uint256 growth0, uint256 growth1) = manager.getFeeGrowthGlobals(m.key.toId());
        return keccak256(
            abi.encode(
                price,
                tick,
                protocolFee,
                fee,
                growth0,
                growth1,
                manager.getLiquidity(m.key.toId()),
                hook.remainingAllowance(_id(m)),
                hook.termsHash(_id(m)),
                hook.isOperating(_id(m)),
                m.vault.getPositions(),
                m.vault.operator(),
                m.vault.operatorEpoch(),
                m.vault.fallbackOperator(),
                m.vault.planNonce(),
                quote.balanceOf(address(m.vault)),
                m.asset.balanceOf(address(m.vault)),
                m.vault.collectedFees0(),
                m.vault.collectedFees1(),
                m.service.reserved(),
                quote.balanceOf(address(m.service))
            )
        );
    }

    function _vested(AgreementModel storage a) private view returns (uint256) {
        uint256 end = a.settledAt == 0 ? _now() : a.settledAt;
        if (end > SERVICE_END) end = SERVICE_END;
        return a.total * (end - START) / (SERVICE_END - START);
    }

    function _cancel(Market storage m, uint256 agreement) private {
        AgreementModel storage a = m.agreements[agreement];
        if (a.settledAt == 0) a.settledAt = _now();
    }

    function _params(Market storage m, bool quoteOut, uint256 amount) private view returns (SwapParams memory) {
        bool quoteFirst = m.key.currency0 == Currency.wrap(address(quote));
        bool zeroForOne = quoteOut != quoteFirst;
        return SwapParams(
            zeroForOne,
            quoteOut ? int256(amount) : -int256(amount),
            zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
        );
    }

    function _wrapped(bytes4 callback, bytes memory reason) private view returns (bytes memory) {
        return abi.encodeWithSelector(
            CustomRevert.WrappedError.selector,
            address(hook),
            callback,
            reason,
            abi.encodeWithSelector(Hooks.HookCallFailed.selector)
        );
    }

    function _id(Market storage m) private view returns (bytes32) {
        return PoolId.unwrap(m.key.toId());
    }

    function _other(Market storage m) private view returns (Market storage) {
        return m.issuer == markets[0].issuer ? markets[1] : markets[0];
    }

    function _net(Market storage m) private view returns (int256) {
        return m.traderQuoteDelta + int256(m.protocolQuote);
    }

    function _warp(uint256 timestamp) private {
        vm.warp(timestamp);
        _checkAll();
    }

    function _now() private view returns (uint256) {
        return vm.getBlockTimestamp();
    }

    function _draw(uint256 seed, uint256 counter) private pure returns (uint256) {
        return uint256(keccak256(abi.encode(seed, counter)));
    }
}
