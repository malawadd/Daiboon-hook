// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {MandateHook} from "../src/MandateHook.sol";
import {IssuerVault} from "../src/IssuerVault.sol";
import {OperatorRegistry} from "../src/OperatorRegistry.sol";
import {ServiceEscrow} from "../src/ServiceEscrow.sol";
import {DemoERC20} from "../src/demo/DemoERC20.sol";
import {DemoSwapRouter} from "../src/demo/DemoSwapRouter.sol";
import {HookFactory} from "../src/demo/HookFactory.sol";

contract ForeignLiquidityProvider is IUnlockCallback {
    IPoolManager manager;
    constructor(IPoolManager manager_) { manager = manager_; }
    function add(PoolKey memory key) external { manager.unlock(abi.encode(key)); }
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(manager));
        PoolKey memory key = abi.decode(data, (PoolKey));
        manager.modifyLiquidity(key, ModifyLiquidityParams(-6000, 6000, 100, bytes32(0)), "");
        return "";
    }
}

contract MarketLifecycleTest is Test {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;
    PoolManager manager;
    OperatorRegistry registry;
    MandateHook hook;
    IssuerVault vault;
    ServiceEscrow escrow;
    DemoERC20 quote;
    DemoERC20 asset;
    DemoSwapRouter router;
    PoolKey key;
    bytes32 id;
    address issuer = address(0x1001);
    address operatorA = address(0x2001);
    address operatorB = address(0x2002);
    address trader = address(0x3001);
    uint256 constant UNIT = 1e6;
    uint128 constant LIQUIDITY = 300_000e6;

    function setUp() public {
        manager = new PoolManager(address(this));
        registry = new OperatorRegistry(address(this));
        registry.setApproved(operatorA, true);
        registry.setApproved(operatorB, true);
        quote = new DemoERC20("Demo USDC", "dUSDC", 6);
        asset = new DemoERC20("Demo Issuer Asset", "dASSET", 6);
        HookFactory factory = new HookFactory();
        bytes memory creation = abi.encodePacked(type(MandateHook).creationCode, abi.encode(IPoolManager(address(manager)), address(this), Currency.wrap(address(quote))));
        bytes32 initHash = keccak256(creation);
        bytes32 salt;
        for (uint256 i; ; ++i) {
            salt = bytes32(i);
            address predicted = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(factory), salt, initHash)))));
            if (uint160(predicted) & 0x3fff == 0x2ac0) break;
        }
        hook = MandateHook(factory.deploy(salt, creation));
        (vault, key) = _createVault(asset, issuer);
        id = PoolId.unwrap(key.toId());
        router = new DemoSwapRouter(manager);
        _fundAndLaunch(vault, asset, issuer);
        vm.prank(operatorA); vault.modifyPositions(_change(-6000, 6000, int256(uint256(LIQUIDITY))));
        asset.mint(trader, 1_000_000e6);
        quote.mint(trader, 1_000_000e6);
        vm.startPrank(trader);
        asset.approve(address(router), type(uint256).max);
        quote.approve(address(router), type(uint256).max);
        vm.stopPrank();
        escrow = new ServiceEscrow(issuer, address(quote));
        quote.mint(issuer, 3_000e6);
        vm.startPrank(issuer);
        quote.approve(address(escrow), type(uint256).max);
        escrow.fund(3_000e6);
        vm.stopPrank();
    }

    function _createVault(DemoERC20 token, address owner) internal returns (IssuerVault v, PoolKey memory k) {
        (address c0, address c1) = address(token) < address(quote) ? (address(token), address(quote)) : (address(quote), address(token));
        k = PoolKey(Currency.wrap(c0), Currency.wrap(c1), 0x800000, 60, IHooks(address(hook)));
        v = new IssuerVault(manager, owner, registry, k, -12_000, 12_000, 1_000_000e6, 100_000e6, 100_000e6);
        hook.registerPool(k, address(v), 20_000e6, uint64(block.timestamp + 30 days), 500, 20_000);
    }

    function _fundAndLaunch(IssuerVault v, DemoERC20 token, address owner) internal {
        token.mint(owner, 100_000e6);
        quote.mint(owner, 103_000e6);
        ServiceEscrow service = new ServiceEscrow(owner, address(quote));
        vm.startPrank(owner);
        token.approve(address(v), type(uint256).max);
        quote.approve(address(v), type(uint256).max);
        v.fund(address(token), 100_000e6);
        v.fund(address(quote), 100_000e6);
        quote.approve(address(service), type(uint256).max);
        service.fund(3000e6);
        service.setController(address(v));
        service.createAgreement(v.poolId(), operatorA, 2400e6, uint64(block.timestamp), uint64(block.timestamp + 30 days));
        service.createAgreement(v.poolId(), operatorB, 600e6, uint64(block.timestamp), uint64(block.timestamp + 30 days));
        vm.stopPrank();
        vm.prank(operatorA); service.acceptAgreement(0);
        vm.prank(operatorB); service.acceptAgreement(1);
        vm.startPrank(owner);
        v.configureService(service, 0);
        v.proposeOperator(operatorA);
        v.proposeFallback(operatorB, 1);
        vm.stopPrank();
        vm.prank(operatorA); v.acceptOperator();
        vm.prank(operatorB); v.acceptFallback();
        vm.startPrank(owner);
        v.launch(uint160(1 << 96), 3000);
        vm.stopPrank();
    }

    function _change(int24 lower, int24 upper, int256 delta) internal pure returns (IssuerVault.PositionChange[] memory c) {
        c = new IssuerVault.PositionChange[](1);
        c[0] = IssuerVault.PositionChange(lower, upper, delta, type(uint128).max, type(uint128).max, 0, 0);
    }

    function _out(uint256 amount) internal returns (BalanceDelta) {
        bool direction = Currency.unwrap(key.currency1) == address(quote);
        vm.prank(trader);
        return router.swap(key, SwapParams(direction, int256(amount), direction ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1), type(uint128).max, amount, block.timestamp);
    }

    function _in(uint256 amount) internal returns (BalanceDelta) {
        bool direction = Currency.unwrap(key.currency0) == address(quote);
        vm.prank(trader);
        return router.swap(key, SwapParams(direction, -int256(amount), direction ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1), amount, 0, block.timestamp);
    }

    function _net(bytes32 poolId_) internal view returns (int256 net) { (,,, net,,,,,) = hook.policies(poolId_); }

    function testPermissionBitsMinedByCreate2() public view { assertEq(uint160(address(hook)) & 0x3fff, hook.REQUIRED_FLAGS()); }

    function testExternalSwapConsumesRealQuoteAndLedger() public {
        uint256 beforeBalance = quote.balanceOf(trader);
        _out(12_000e6);
        assertEq(quote.balanceOf(trader) - beforeBalance, 12_000e6);
        assertEq(_net(id), int256(12_000e6));
        assertEq(hook.remainingAllowance(id), 8_000e6);
    }

    function testSwapPastBudgetRevertsAndRollsBackAllState() public {
        _out(12_000e6);
        uint256 traderQuote = quote.balanceOf(trader);
        (uint160 sqrtBefore,,,) = IPoolManager(address(manager)).getSlot0(key.toId());
        vm.expectRevert(); _out(10_000e6);
        assertEq(_net(id), int256(12_000e6));
        assertEq(quote.balanceOf(trader), traderQuote);
        (uint160 sqrtAfter,,,) = IPoolManager(address(manager)).getSlot0(key.toId());
        assertEq(sqrtAfter, sqrtBefore);
    }

    function testCounterflowRestoresNetAllowance() public {
        _out(12_000e6); _in(3_000e6);
        assertEq(_net(id), int256(9_000e6));
        vm.expectRevert(); _out(12_000e6);
        _out(10_000e6);
        assertEq(_net(id), int256(19_000e6));
    }

    function testProtocolFeesAreExcludedFromIncomingBudgetCredit() public {
        manager.setProtocolFeeController(address(this));
        manager.setProtocolFee(key, uint24(1000 | (1000 << 12)));
        _out(12_000e6);
        uint256 protocolBefore = manager.protocolFeesAccrued(Currency.wrap(address(quote)));
        _in(3_000e6);
        uint256 accrued = manager.protocolFeesAccrued(Currency.wrap(address(quote))) - protocolBefore;
        assertGt(accrued, 0);
        assertEq(_net(id), int256(9_000e6 + accrued));
    }

    function testPublicSwapDoesNotNeedOperatorOnlineOrRouterIdentity() public {
        vm.prank(issuer); vault.revokeOperator();
        assertEq(vault.operator(), address(0));
        _out(1000e6);
        assertEq(_net(id), int256(1000e6));
    }

    function testFallbackPreservesLedgerAndRevokesOldOperator() public {
        _out(19_000e6);
        vm.prank(issuer); vault.activateFallback();
        assertEq(vault.operator(), operatorB);
        assertEq(_net(id), int256(19_000e6));
        vm.prank(operatorA); vm.expectRevert(IssuerVault.Unauthorized.selector); vault.setFee(4000);
        vm.prank(operatorB); vault.setFee(4000);
        vm.expectRevert(); _out(2_000e6);
    }

    function testUnauthorizedFallbackActivationRejected() public {
        vm.prank(operatorB); vm.expectRevert(IssuerVault.Unauthorized.selector); vault.activateFallback();
    }

    function testOperatorCannotRaiseBudgetOrWithdraw() public {
        vm.prank(operatorA); vm.expectRevert(MandateHook.Unauthorized.selector); hook.setBudget(id, 100_000e6);
        vm.prank(operatorA); vm.expectRevert(IssuerVault.Unauthorized.selector); vault.withdraw(address(quote), 100e6, operatorA);
    }

    function testBudgetChangeRequiresFreshOperatorAcceptance() public {
        vm.prank(issuer); hook.setBudget(id, 25_000e6);
        vm.prank(operatorA); vm.expectRevert(IssuerVault.Unauthorized.selector); vault.setFee(4000);
        vm.prank(issuer); vault.proposeOperator(operatorA);
        vm.prank(operatorA); vault.acceptOperator();
        vm.prank(operatorA); vault.setFee(4000);
    }

    function testChangedProposalTermsCannotBeAccepted() public {
        vm.prank(issuer); vault.proposeOperator(operatorA);
        vm.prank(issuer); hook.setBudget(id, 25_000e6);
        vm.prank(operatorA); vm.expectRevert(IssuerVault.Unauthorized.selector); vault.acceptOperator();
        vm.prank(issuer); vm.expectRevert(IssuerVault.Unauthorized.selector); vault.activateFallback();
    }

    function testRegistryRevocationImmediatelyBlocksOperator() public {
        registry.setApproved(operatorA, false);
        vm.prank(operatorA); vm.expectRevert(IssuerVault.Unauthorized.selector); vault.setFee(4000);
        vm.prank(issuer); vault.setFee(4000);
    }

    function testFeeAndPositionBoundsAreEnforced() public {
        vm.prank(operatorA); vm.expectRevert(MandateHook.BadConfiguration.selector); vault.setFee(50_000);
        vm.prank(operatorA); vm.expectRevert(IssuerVault.BadConfiguration.selector); vault.modifyPositions(_change(-12_060, 6000, 100));
        vm.prank(operatorA); vm.expectRevert(IssuerVault.BadConfiguration.selector); vault.modifyPositions(_change(-6001, 6000, 100));
        vm.prank(operatorA); vm.expectRevert(IssuerVault.BadConfiguration.selector); vault.modifyPositions(_change(-6000, 6000, 1_000_000e6));
    }

    function testForeignLiquidityProviderCannotJoinIssuerPool() public {
        ForeignLiquidityProvider foreign = new ForeignLiquidityProvider(manager);
        vm.expectRevert(); foreign.add(key);
    }

    function testOnlyCommittedVaultCanInitializePool() public {
        DemoERC20 token2 = new DemoERC20("Second asset", "SECOND", 6);
        (IssuerVault v2, PoolKey memory k2) = _createVault(token2, issuer);
        vm.expectRevert(); manager.initialize(k2, uint160(1 << 96));
        _fundAndLaunch(v2, token2, issuer);
        assertTrue(v2.launched());
    }

    function testDuplicatePoolRegistrationCannotResetBudget() public {
        _out(1000e6);
        vm.expectRevert(MandateHook.AlreadyRegistered.selector);
        hook.registerPool(key, address(vault), 20_000e6, uint64(block.timestamp + 30 days), 500, 20_000);
        assertEq(_net(id), int256(1000e6));
    }

    function testHookCallbackCannotBeForged() public {
        vm.expectRevert(MandateHook.Unauthorized.selector);
        hook.beforeSwap(trader, key, SwapParams(true, -100, TickMath.MIN_SQRT_PRICE + 1), "");
    }

    function testPausedPoolRejectsTradesButIssuerCanRecover() public {
        vm.prank(issuer); hook.setPaused(id, true);
        vm.expectRevert(); _out(100e6);
        vm.prank(operatorA); vm.expectRevert(IssuerVault.NotOperating.selector); vault.modifyPositions(_change(-6000, 6000, -int256(uint256(LIQUIDITY))));
        vm.prank(issuer); vault.modifyPositions(_change(-6000, 6000, -int256(uint256(LIQUIDITY))));
        assertEq(vault.totalLiquidity(), 0);
        uint256 recovered = quote.balanceOf(address(vault));
        vm.prank(issuer); vault.withdraw(address(quote), recovered, issuer);
        assertEq(quote.balanceOf(address(vault)), 0);
        assertGt(recovered, 99_999e6);
    }

    function testExpiredPoolStillPermitsIssuerRecovery() public {
        vm.warp(block.timestamp + 31 days);
        vm.expectRevert(); _out(100e6);
        vm.prank(issuer); vault.modifyPositions(_change(-6000, 6000, -int256(uint256(LIQUIDITY))));
        assertEq(vault.totalLiquidity(), 0);
    }

    function testRebalanceAndDepositDoNotResetBudget() public {
        _out(10_000e6);
        vm.prank(operatorA); vault.modifyPositions(_change(-6000, 6000, -100_000e6));
        vm.prank(operatorA); vault.modifyPositions(_change(-5400, 6600, 100_000e6));
        quote.mint(issuer, 1000e6);
        vm.prank(issuer); vault.fund(address(quote), 1000e6);
        assertEq(_net(id), int256(10_000e6));
    }

    function testPositionSlotsAreReusedAfterClosure() public {
        for (uint256 i; i < 20; ++i) {
            vm.prank(operatorA); vault.modifyPositions(_change(-6000, 6000, -int256(uint256(LIQUIDITY))));
            assertEq(vault.positionCount(), 0);
            vm.prank(operatorA); vault.modifyPositions(_change(-6000, 6000, int256(uint256(LIQUIDITY))));
        }
        assertEq(vault.positionCount(), 1);
    }

    function testIndependentPoolsKeepSeparateLedgers() public {
        DemoERC20 second = new DemoERC20("Second asset", "SECOND", 6);
        (IssuerVault v2, PoolKey memory k2) = _createVault(second, issuer);
        _fundAndLaunch(v2, second, issuer);
        vm.prank(issuer); v2.modifyPositions(_change(-6000, 6000, int256(uint256(LIQUIDITY))));
        _out(19_000e6);
        assertEq(_net(PoolId.unwrap(k2.toId())), 0);
        assertEq(hook.remainingAllowance(PoolId.unwrap(k2.toId())), 20_000e6);
        assertEq(_net(id), int256(19_000e6));
    }

    function testRouterSlippageFailureRollsBackLedger() public {
        bool direction = Currency.unwrap(key.currency1) == address(quote);
        vm.prank(trader); vm.expectRevert(DemoSwapRouter.Slippage.selector);
        router.swap(key, SwapParams(direction, int256(1000e6), direction ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1), 1, 1000e6, block.timestamp);
        assertEq(_net(id), 0);
    }

    function testRouterRequiresCallerFunding() public {
        bool direction = Currency.unwrap(key.currency1) == address(quote);
        vm.prank(address(0xbad)); vm.expectRevert();
        router.swap(key, SwapParams(direction, int256(1000e6), direction ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1), type(uint128).max, 1000e6, block.timestamp);
        assertEq(_net(id), 0);
    }

    function testEscrowFundingCannotBeDoublePromised() public {
        vm.startPrank(issuer);
        escrow.createAgreement(id, operatorA, 2000e6, uint64(block.timestamp + 1), uint64(block.timestamp + 1001));
        vm.expectRevert(ServiceEscrow.InsufficientFunding.selector);
        escrow.createAgreement(id, operatorB, 2000e6, uint64(block.timestamp + 1), uint64(block.timestamp + 1001));
        vm.expectRevert(ServiceEscrow.InsufficientFunding.selector); escrow.refundUnreserved(2000e6);
        vm.stopPrank();
        assertEq(escrow.reserved(), 2000e6);
        assertEq(quote.balanceOf(address(escrow)), 3000e6);
    }

    function testEscrowCancellationPreservesEarnedPayment() public {
        uint64 start = uint64(block.timestamp + 10);
        vm.prank(issuer); uint256 agreementId = escrow.createAgreement(id, operatorA, 3000e6, start, start + 1000);
        vm.prank(operatorA); escrow.acceptAgreement(agreementId);
        vm.warp(start + 500);
        vm.prank(issuer); escrow.cancelAgreement(agreementId);
        assertEq(escrow.earned(agreementId), 1500e6);
        assertEq(escrow.reserved(), 1500e6);
        vm.prank(issuer); escrow.refundUnreserved(1500e6);
        vm.warp(start + 2000);
        vm.prank(operatorA); escrow.claim(agreementId);
        assertEq(quote.balanceOf(operatorA), 1500e6);
        assertEq(escrow.reserved(), 0);
        vm.prank(operatorA); assertEq(escrow.claim(agreementId), 0);
    }

    function testUnacceptedOrLateServiceDoesNotAccrue() public {
        uint64 start = uint64(block.timestamp + 10);
        vm.prank(issuer); uint256 agreementId = escrow.createAgreement(id, operatorA, 3000e6, start, start + 1000);
        vm.warp(start + 500);
        assertEq(escrow.earned(agreementId), 0);
        vm.prank(operatorA); vm.expectRevert(ServiceEscrow.InvalidTerms.selector); escrow.acceptAgreement(agreementId);
        vm.prank(issuer); escrow.cancelAgreement(agreementId);
        vm.prank(issuer); escrow.refundUnreserved(3000e6);
        assertEq(quote.balanceOf(address(escrow)), 0);
    }

    function testServiceEscrowIsSeparateFromPoolAndOperatorCustody() public {
        _out(10_000e6);
        assertEq(quote.balanceOf(address(escrow)), 3000e6);
        vm.prank(operatorA); vm.expectRevert(ServiceEscrow.Unauthorized.selector); escrow.refundUnreserved(3000e6);
    }

    function testFuzz_AllowedQuoteOutflowMatchesActualBalance(uint128 raw) public {
        uint256 amount = bound(uint256(raw), 1, 20_000e6);
        uint256 beforeBalance = quote.balanceOf(trader);
        _out(amount);
        assertEq(quote.balanceOf(trader) - beforeBalance, amount);
        assertEq(_net(id), int256(amount));
        assertLe(_net(id), int256(20_000e6));
    }

    function testFuzz_RoundTripConsumesNetRatherThanGrossTurnover(uint128 raw) public {
        uint256 amount = bound(uint256(raw), 100e6, 10_000e6);
        _out(amount);
        _in(amount / 2);
        assertEq(_net(id), int256(amount - amount / 2));
    }

    function testFuzz_ServiceCannotPayMoreThanPrefundedAmount(uint64 elapsed) public {
        uint64 start = uint64(block.timestamp + 1);
        vm.prank(issuer); uint256 agreementId = escrow.createAgreement(id, operatorA, 3000e6, start, start + 1000);
        vm.prank(operatorA); escrow.acceptAgreement(agreementId);
        vm.warp(uint256(start) + bound(uint256(elapsed), 0, 2000));
        vm.prank(operatorA); escrow.claim(agreementId);
        assertLe(quote.balanceOf(operatorA), 3000e6);
        assertEq(quote.balanceOf(address(escrow)) + quote.balanceOf(operatorA), 3000e6);
        assertEq(escrow.reserved(), quote.balanceOf(address(escrow)));
    }
}
