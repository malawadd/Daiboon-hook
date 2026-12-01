// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {MandateHook} from "../src/MandateHook.sol";
import {IssuerVault} from "../src/IssuerVault.sol";
import {BandedIssuerVault} from "../src/BandedIssuerVault.sol";
import {OperatorRegistry} from "../src/OperatorRegistry.sol";
import {ServiceEscrow} from "../src/ServiceEscrow.sol";
import {DemoERC20} from "../src/demo/DemoERC20.sol";
import {DemoSwapRouter} from "../src/demo/DemoSwapRouter.sol";
import {HookFactory} from "../src/demo/HookFactory.sol";

/// @dev The issuer owns the reserve. The accepted operator can manage other ranges.
contract ReserveOperator {
    IssuerVault private immutable market;
    address private immutable administrator;
    error ReservedRange();

    constructor(IssuerVault market_, address administrator_) {
        market = market_;
        administrator = administrator_;
    }

    function accept(ServiceEscrow service, uint256 id) external {
        require(msg.sender == administrator);
        service.acceptAgreement(id);
        if (id == 0) market.acceptOperator();
        else market.acceptFallback();
    }

    function modifyPositions(IssuerVault.PositionChange[] calldata changes) external {
        require(msg.sender == administrator);
        for (uint256 i; i < changes.length; ++i) {
            if (changes[i].lower == -6000 && changes[i].upper == 6000) revert ReservedRange();
        }
        market.modifyPositions(changes);
    }

    function setFee(uint24 fee) external {
        require(msg.sender == administrator);
        market.setFee(fee);
    }
}

abstract contract BindingMandateFixture is Test {
    using PoolIdLibrary for PoolKey;

    uint128 internal constant OPENING_LIQUIDITY = 300_000e6;
    uint128 internal constant FLOOR = 200_000e6;
    int24 internal constant LOWER = -360;
    int24 internal constant UPPER = 360;
    uint128 internal constant INVENTORY = 100_000e6;
    uint256 internal constant BUDGET = 20_000e6;
    address internal constant ISSUER = address(0x1001);
    address internal constant PRIMARY = address(0x2001);
    address internal constant STANDBY = address(0x2002);
    address internal constant HOLDER = address(0x3001);

    IPoolManager internal manager;
    OperatorRegistry internal registry;
    MandateHook internal hook;
    DemoERC20 internal asset;
    DemoERC20 internal quote;
    DemoSwapRouter internal router;
    IssuerVault internal vault;
    ServiceEscrow internal service;
    PoolKey internal key;
    bytes32 internal id;
    bool internal assetIs0;
    address internal primary;
    address internal standby;

    function setUp() public virtual {
        vm.warp(1 days);
        manager = new PoolManager(address(this));
        registry = new OperatorRegistry(address(this));
        asset = new DemoERC20("Issued asset", "dAsset", 6);
        quote = new DemoERC20("Quote", "dQuote", 6);
        HookFactory factory = new HookFactory();
        bytes memory code = abi.encodePacked(type(MandateHook).creationCode, abi.encode(manager, address(this), Currency.wrap(address(quote))));
        bytes32 hash = keccak256(code);
        for (uint256 n; ; ++n) {
            bytes32 salt = bytes32(n);
            address predicted = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(factory), salt, hash)))));
            if (uint160(predicted) & 0x3fff == 0x2ac0) {
                hook = MandateHook(factory.deploy(salt, code));
                break;
            }
        }
        assetIs0 = address(asset) < address(quote);
        (address token0, address token1) = assetIs0 ? (address(asset), address(quote)) : (address(quote), address(asset));
        key = PoolKey(Currency.wrap(token0), Currency.wrap(token1), 0x800000, 60, IHooks(address(hook)));
        id = PoolId.unwrap(key.toId());
        router = new DemoSwapRouter(manager);
        asset.mint(HOLDER, INVENTORY);
        vm.prank(HOLDER);
        asset.approve(address(router), type(uint256).max);
    }

    function _market(bool banded, bool passiveReserve) internal {
        _prepareMarket(banded, passiveReserve);
        vm.startPrank(ISSUER);
        vault.launch(uint160(1 << 96), 3000);
        vault.modifyPositions(_change(-6000, 6000, int256(uint256(OPENING_LIQUIDITY))));
        vm.stopPrank();
    }

    function _prepareMarket(bool banded, bool passiveReserve) internal {
        if (banded) {
            vault = new BandedIssuerVault(manager, ISSUER, registry, key, -12_000, 12_000, 1_000_000e6, INVENTORY, INVENTORY, LOWER, UPPER, FLOOR);
        } else {
            vault = new IssuerVault(manager, ISSUER, registry, key, -12_000, 12_000, 1_000_000e6, INVENTORY, INVENTORY);
        }
        hook.registerPool(key, address(vault), BUDGET, uint64(block.timestamp + 31 days), 500, 20_000);
        primary = passiveReserve ? address(new ReserveOperator(vault, PRIMARY)) : PRIMARY;
        standby = passiveReserve ? address(new ReserveOperator(vault, STANDBY)) : STANDBY;
        registry.setApproved(primary, true);
        registry.setApproved(standby, true);
        service = new ServiceEscrow(ISSUER, address(quote));
        asset.mint(ISSUER, INVENTORY);
        quote.mint(ISSUER, INVENTORY + 3000e6);
        vm.startPrank(ISSUER);
        asset.approve(address(vault), INVENTORY);
        quote.approve(address(vault), INVENTORY);
        vault.fund(address(asset), INVENTORY);
        vault.fund(address(quote), INVENTORY);
        quote.approve(address(service), 3000e6);
        service.fund(3000e6);
        service.setController(address(vault));
        service.createAgreement(id, primary, 2400e6, uint64(block.timestamp), uint64(block.timestamp + 30 days));
        service.createAgreement(id, standby, 600e6, uint64(block.timestamp), uint64(block.timestamp + 30 days));
        vault.configureService(service, 0);
        vault.proposeOperator(primary);
        vault.proposeFallback(standby, 1);
        vm.stopPrank();

        vm.startPrank(PRIMARY);
        if (passiveReserve) ReserveOperator(primary).accept(service, 0);
        else { service.acceptAgreement(0); vault.acceptOperator(); }
        vm.stopPrank();
        vm.startPrank(STANDBY);
        if (passiveReserve) ReserveOperator(standby).accept(service, 1);
        else { service.acceptAgreement(1); vault.acceptFallback(); }
        vm.stopPrank();
    }

    function _move(int24 lower, int24 upper, int256 delta) internal pure returns (IssuerVault.PositionChange memory) {
        return IssuerVault.PositionChange(lower, upper, delta, type(uint128).max, type(uint128).max, 0, 0);
    }

    function _change(int24 lower, int24 upper, int256 delta) internal pure returns (IssuerVault.PositionChange[] memory changes) {
        changes = new IssuerVault.PositionChange[](1);
        changes[0] = _move(lower, upper, delta);
    }

    function _repartition(int24 leftEnd, int24 rightStart) internal pure returns (IssuerVault.PositionChange[] memory changes) {
        changes = new IssuerVault.PositionChange[](3);
        changes[0] = _move(-6000, 6000, -int256(uint256(OPENING_LIQUIDITY)));
        changes[1] = _move(-600, leftEnd, int256(uint256(FLOOR)));
        changes[2] = _move(rightStart, 600, int256(uint256(FLOOR)));
    }

    function _plan(address provider, uint24 fee, IssuerVault.PositionChange[] memory changes) internal returns (uint256 gasUsed) {
        bytes32 terms = vault.termsHash();
        uint64 epoch = vault.operatorEpoch();
        uint64 nonce = vault.planNonce();
        vm.prank(provider);
        uint256 startGas = gasleft();
        vault.executePlan(keccak256(abi.encode(changes)), epoch, terms, uint64(block.timestamp + 1 minutes), nonce, fee, changes);
        gasUsed = startGas - gasleft();
    }

    function _sell(uint256 input, uint256 floor, int24 magnitude) internal returns (uint256 debit, uint256 credit, uint256 gasUsed) {
        uint256 assetBefore = asset.balanceOf(HOLDER);
        uint256 quoteBefore = quote.balanceOf(HOLDER);
        uint160 limit = TickMath.getSqrtPriceAtTick(assetIs0 ? -magnitude : magnitude);
        vm.prank(HOLDER);
        uint256 startGas = gasleft();
        router.swap(key, SwapParams(assetIs0, -int256(input), limit), input, floor, block.timestamp);
        gasUsed = startGas - gasleft();
        debit = assetBefore - asset.balanceOf(HOLDER);
        credit = quote.balanceOf(HOLDER) - quoteBefore;
    }
}

contract BindingMandateTest is BindingMandateFixture {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    function callPlan(address provider, uint24 fee, IssuerVault.PositionChange[] memory changes) external {
        _plan(provider, fee, changes);
    }

    function callSell(uint256 input, uint256 minimum, int24 magnitude) external {
        _sell(input, minimum, magnitude);
    }

    function testCompliantPlanMakesSameHolderReceiptWithMeasuredCost() public {
        uint256 snap = vm.snapshotState();
        _market(false, false);
        uint256 stockGas = _plan(primary, 4200, _repartition(-60, -60));
        uint256 quoteIdle = quote.balanceOf(address(vault));
        uint256 assetIdle = asset.balanceOf(address(vault));
        (uint256 debit, uint256 credit, uint256 stockSwapGas) = _sell(35e6, 34e6, 210);
        assertEq(debit, 35e6);

        assertTrue(vm.revertToStateAndDelete(snap));
        _market(true, false);
        uint256 bandGas = _plan(primary, 4200, _repartition(-60, -60));
        assertEq(quote.balanceOf(address(vault)), quoteIdle);
        assertEq(asset.balanceOf(address(vault)), assetIdle);
        (uint256 bandDebit, uint256 bandCredit, uint256 bandSwapGas) = _sell(35e6, 34e6, 210);
        assertEq(bandDebit, debit);
        assertEq(bandCredit, credit);
        assertEq(vault.planNonce(), 1);
        assertEq(vault.positionCount(), 2);
        emit log_named_uint("stock compliant plan call gas", stockGas);
        emit log_named_uint("band compliant plan call gas", bandGas);
        emit log_named_uint("stock holder call gas", stockSwapGas);
        emit log_named_uint("band holder call gas", bandSwapGas);
        emit log_named_uint("matched holder credit raw", credit);
    }

    function testGapPlanAndAdverseMovePreserveBoundedHolderOrder() public {
        uint256 snap = vm.snapshotState();
        IssuerVault.PositionChange[] memory gap = assetIs0 ? _repartition(-240, -180) : _repartition(180, 240);
        _market(false, false);
        _plan(primary, 3000, gap);
        assertEq(manager.getLiquidity(key.toId()), FLOOR);
        (uint256 stockFirstDebit, uint256 stockFirstCredit,) = _sell(1500e6, 1400e6, 210);
        assertEq(stockFirstDebit, 1500e6);
        uint256 stockQuote = quote.balanceOf(HOLDER);
        uint256 stockAsset = asset.balanceOf(HOLDER);
        vm.expectRevert(DemoSwapRouter.Slippage.selector);
        this.callSell(1500e6, 1400e6, 210);
        assertEq(quote.balanceOf(HOLDER), stockQuote);
        assertEq(asset.balanceOf(HOLDER), stockAsset);

        assertTrue(vm.revertToStateAndDelete(snap));
        _market(true, false);
        int24 gapTick = assetIs0 ? int24(-240) : int24(180);
        vm.expectRevert(abi.encodeWithSelector(BandedIssuerVault.BelowBandFloor.selector, gapTick, 0, FLOOR));
        this.callPlan(primary, 3000, gap);
        assertEq(vault.planNonce(), 0);
        assertEq(vault.positionCount(), 1);
        (, int24 beforeTick,,) = manager.getSlot0(key.toId());
        (uint256 firstDebit, uint256 firstCredit,) = _sell(1500e6, 1400e6, 210);
        (, int24 movedTick,,) = manager.getSlot0(key.toId());
        (uint256 followDebit, uint256 followCredit, uint256 followGas) = _sell(1500e6, 1400e6, 210);
        assertEq(firstDebit, stockFirstDebit);
        assertTrue(beforeTick != movedTick);
        assertEq(followDebit, 1500e6);
        assertGe(followCredit, 1400e6);
        emit log_named_uint("stock initial sale credit raw", stockFirstCredit);
        emit log_named_uint("band initial sale credit raw", firstCredit);
        emit log_named_uint("band follow-up sale credit raw", followCredit);
        emit log_named_uint("band follow-up call gas", followGas);
        emit log_named_int("band price tick after first sale", movedTick);
    }

    function testStandbyHonorsFloorAndIssuerCanRecallWhilePaused() public {
        _market(true, false);
        IssuerVault.PositionChange[] memory deficit = _change(-6000, 6000, -int256(uint256(OPENING_LIQUIDITY - FLOOR + 1)));
        vm.expectPartialRevert(BandedIssuerVault.BelowBandFloor.selector);
        vm.prank(primary);
        vault.modifyPositions(deficit);
        vm.prank(ISSUER);
        vault.activateFallback();
        assertEq(vault.operator(), standby);
        assertEq(vault.operatorTermsHash(), vault.termsHash());
        vm.expectRevert(IssuerVault.Unauthorized.selector);
        vm.prank(primary);
        vault.setFee(4200);
        vm.expectPartialRevert(BandedIssuerVault.BelowBandFloor.selector);
        vm.prank(standby);
        vault.modifyPositions(deficit);
        vm.prank(ISSUER);
        vault.modifyPositions(deficit);

        vm.expectPartialRevert(BandedIssuerVault.BelowBandFloor.selector);
        vm.prank(standby);
        vault.setFee(4200);
        vm.expectPartialRevert(BandedIssuerVault.BelowBandFloor.selector);
        this.callPlan(standby, 4200, new IssuerVault.PositionChange[](0));
        assertEq(vault.planNonce(), 0);
        (,,, uint24 fee) = manager.getSlot0(key.toId());
        assertEq(fee, 3000);
        _plan(standby, 4200, _change(-6000, 6000, 1));
        assertEq(vault.totalLiquidity(), FLOOR);

        vm.prank(ISSUER);
        hook.setPaused(id, true);
        uint256 holderBefore = quote.balanceOf(HOLDER);
        vm.expectRevert();
        this.callSell(35e6, 1, 210);
        assertEq(quote.balanceOf(HOLDER), holderBefore);
        uint256 assetBefore = asset.balanceOf(ISSUER);
        uint256 quoteBefore = quote.balanceOf(ISSUER);
        vm.startPrank(ISSUER);
        vault.closeAllPositions(1, 1);
        vault.withdraw(address(asset), asset.balanceOf(address(vault)), ISSUER);
        vault.withdraw(address(quote), quote.balanceOf(address(vault)), ISSUER);
        vm.stopPrank();
        assertEq(vault.totalLiquidity(), 0);
        assertGt(asset.balanceOf(ISSUER), assetBefore);
        assertGt(quote.balanceOf(ISSUER), quoteBefore);
    }

    function testIssuerReserveAndBandBothProtectHolderThroughHandover() public {
        uint256 snap = vm.snapshotState();
        _market(false, true);
        uint256 quoteIdle = quote.balanceOf(address(vault));
        uint256 assetIdle = asset.balanceOf(address(vault));
        vm.prank(ISSUER);
        uint256 startGas = gasleft();
        vault.activateFallback();
        uint256 reserveActivationGas = startGas - gasleft();
        assertEq(vault.operator(), standby);
        IssuerVault.PositionChange[] memory removal = _change(-6000, 6000, -int256(uint256(OPENING_LIQUIDITY)));
        vm.expectRevert(ReserveOperator.ReservedRange.selector);
        vm.prank(STANDBY);
        ReserveOperator(standby).modifyPositions(removal);
        (uint256 reserveDebit, uint256 reserveCredit,) = _sell(1500e6, 1400e6, 210);

        assertTrue(vm.revertToStateAndDelete(snap));
        _market(true, false);
        assertEq(quote.balanceOf(address(vault)), quoteIdle);
        assertEq(asset.balanceOf(address(vault)), assetIdle);
        vm.prank(ISSUER);
        startGas = gasleft();
        vault.activateFallback();
        uint256 bandActivationGas = startGas - gasleft();
        assertEq(vault.operator(), standby);
        vm.expectPartialRevert(BandedIssuerVault.BelowBandFloor.selector);
        vm.prank(standby);
        vault.modifyPositions(removal);
        (uint256 bandDebit, uint256 bandCredit,) = _sell(1500e6, 1400e6, 210);
        assertEq(bandDebit, reserveDebit);
        assertEq(bandCredit, reserveCredit);
        assertEq(bandDebit, 1500e6);
        emit log_named_uint("reserve activation call gas", reserveActivationGas);
        emit log_named_uint("band activation call gas", bandActivationGas);
        emit log_named_uint("equal post-handover holder credit raw", bandCredit);
    }

    function testBandPreservesBudgetRefusal() public {
        _market(true, false);
        bytes32 originalTerms = vault.operatorTermsHash();
        vm.prank(ISSUER);
        hook.setBudget(id, 100e6);
        assertTrue(originalTerms != vault.termsHash());
        vm.expectRevert();
        this.callSell(1500e6, 1400e6, 210);
        assertEq(hook.remainingAllowance(id), 100e6);
        assertEq(quote.balanceOf(HOLDER), 0);
    }

    function testPauseAndRecallMatchStockHolderAndInventoryOutcomes() public {
        uint256 snap = vm.snapshotState();
        (uint256 stockCredit, uint256 stockPause, uint256 stockRecall, uint256 stockAsset, uint256 stockQuote) = _pauseAndRecall(false);
        assertTrue(vm.revertToStateAndDelete(snap));
        (uint256 bandCredit, uint256 bandPause, uint256 bandRecall, uint256 bandAsset, uint256 bandQuote) = _pauseAndRecall(true);
        assertEq(stockCredit, bandCredit);
        assertEq(stockAsset, bandAsset);
        assertEq(stockQuote, bandQuote);
        emit log_named_uint("holder credit before pause raw", bandCredit);
        emit log_named_uint("stock pause call gas", stockPause);
        emit log_named_uint("band pause call gas", bandPause);
        emit log_named_uint("stock issuer recall call gas", stockRecall);
        emit log_named_uint("band issuer recall call gas", bandRecall);
        emit log_named_uint("recovered issuer asset raw", bandAsset);
        emit log_named_uint("recovered issuer quote raw", bandQuote);
    }

    function _pauseAndRecall(bool banded) private returns (uint256 credit, uint256 pauseGas, uint256 recallGas, uint256 recoveredAsset, uint256 recoveredQuote) {
        _market(banded, false);
        (, credit,) = _sell(1500e6, 1400e6, 210);
        vm.prank(ISSUER);
        uint256 startGas = gasleft();
        hook.setPaused(id, true);
        pauseGas = startGas - gasleft();
        uint256 holderAsset = asset.balanceOf(HOLDER);
        uint256 holderQuote = quote.balanceOf(HOLDER);
        vm.expectRevert();
        this.callSell(1500e6, 1400e6, 210);
        assertEq(asset.balanceOf(HOLDER), holderAsset);
        assertEq(quote.balanceOf(HOLDER), holderQuote);
        vm.prank(ISSUER);
        startGas = gasleft();
        vault.closeAllPositions(1, 1);
        recallGas = startGas - gasleft();
        assertEq(vault.totalLiquidity(), 0);
        recoveredAsset = asset.balanceOf(address(vault));
        recoveredQuote = quote.balanceOf(address(vault));
        vm.startPrank(ISSUER);
        vault.withdraw(address(asset), recoveredAsset, ISSUER);
        vault.withdraw(address(quote), recoveredQuote, ISSUER);
        vm.stopPrank();
        assertEq(asset.balanceOf(ISSUER), recoveredAsset);
        assertEq(quote.balanceOf(ISSUER), recoveredQuote);
    }
}
