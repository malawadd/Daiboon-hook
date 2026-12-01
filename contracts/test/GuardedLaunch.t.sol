// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BandedIssuerVault} from "../src/BandedIssuerVault.sol";
import {IssuerVault} from "../src/IssuerVault.sol";
import {BindingMandateFixture} from "./BindingMandate.t.sol";

contract FixtureV3ReferenceFactory {
    mapping(address => mapping(address => mapping(uint24 => address))) public getPool;

    function setPool(address token0, address token1, uint24 fee, address pool) external {
        getPool[token0][token1][fee] = pool;
    }
}

contract FixtureV3ReferencePool {
    address public immutable token0;
    address public immutable token1;
    uint160 private price;
    bool private unlocked = true;
    uint128 public liquidity = 1;

    constructor(address token0_, address token1_, uint160 startPrice) {
        token0 = token0_;
        token1 = token1_;
        price = startPrice;
    }

    function setState(uint160 spot, uint128 activeLiquidity, bool available) external {
        price = spot;
        liquidity = activeLiquidity;
        unlocked = available;
    }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (price, TickMath.getTickAtSqrtPrice(price), 0, 0, 0, 0, unlocked);
    }
}

contract GuardedLaunchTest is BindingMandateFixture {
    using StateLibrary for IPoolManager;

    uint160 private constant ONE = uint160(1) << 96;
    uint24 private constant FEE = 3000;
    uint24 private constant V3_FEE = 500;

    BandedIssuerVault private banded;
    FixtureV3ReferenceFactory private referenceFactory;
    FixtureV3ReferencePool private referencePool;
    address private token0;
    address private token1;

    event V3LaunchPrice(
        address indexed pool, uint160 anchorSqrtPriceX96, uint160 sqrtPriceX96, uint16 maxDriftBps, uint64 deadline
    );

    function setUp() public override {
        super.setUp();
        _prepareMarket(true, false);
        banded = BandedIssuerVault(address(vault));
        token0 = Currency.unwrap(key.currency0);
        token1 = Currency.unwrap(key.currency1);
        referenceFactory = new FixtureV3ReferenceFactory();
        referencePool = new FixtureV3ReferencePool(token0, token1, ONE);
        referenceFactory.setPool(token0, token1, V3_FEE, address(referencePool));
    }

    function testLaunchUsesExecutionPriceInSamePairOrder() public {
        BandedIssuerVault.V3LaunchReference memory approval = _approval(ONE, 20);
        uint160 executionPrice = TickMath.getSqrtPriceAtTick(-10);
        referencePool.setState(executionPrice, 1, true);

        vm.expectEmit(true, false, false, true, address(banded));
        emit V3LaunchPrice(address(referencePool), ONE, executionPrice, 20, approval.deadline);
        assertEq(_launch(approval), executionPrice);
        _assertPrice(executionPrice);
    }

    function testDriftRollsBackAndFreshApprovalSucceeds() public {
        BandedIssuerVault.V3LaunchReference memory approval = _approval(ONE, 20);
        uint160 executionPrice = TickMath.getSqrtPriceAtTick(100);
        referencePool.setState(executionPrice, 1, true);

        vm.expectRevert(abi.encodeWithSelector(BandedIssuerVault.LaunchPriceDrift.selector, ONE, executionPrice, 20));
        _launch(approval);
        _assertUnlaunched();

        approval.anchorSqrtPriceX96 = executionPrice;
        assertEq(_launch(approval), executionPrice);
        _assertPrice(executionPrice);
    }

    function testUpperDriftBoundaryIsInclusiveWithHighBits() public {
        uint160 anchor = uint160(5) << 130;
        uint160 limit = uint160(6) << 130;
        BandedIssuerVault.V3LaunchReference memory approval = _approval(anchor, 4400);
        referencePool.setState(limit + 1, 1, true);
        vm.expectRevert(abi.encodeWithSelector(BandedIssuerVault.LaunchPriceDrift.selector, anchor, limit + 1, 4400));
        _launch(approval);
        _assertUnlaunched();

        referencePool.setState(limit, 1, true);
        assertEq(_launch(approval), limit);
        _assertPrice(limit);
    }

    function testLowerDriftBoundaryIsInclusiveWithHighBits() public {
        uint160 anchor = uint160(5) << 130;
        uint160 limit = uint160(4) << 130;
        BandedIssuerVault.V3LaunchReference memory approval = _approval(anchor, 3600);
        referencePool.setState(limit - 1, 1, true);
        vm.expectRevert(abi.encodeWithSelector(BandedIssuerVault.LaunchPriceDrift.selector, anchor, limit - 1, 3600));
        _launch(approval);
        _assertUnlaunched();

        referencePool.setState(limit, 1, true);
        assertEq(_launch(approval), limit);
        _assertPrice(limit);
    }

    function testGuardedLaunchPreservesIssuerAuthorityAndServicePrerequisites() public {
        BandedIssuerVault.V3LaunchReference memory approval = _approval(ONE, 0);

        vm.prank(PRIMARY);
        vm.expectRevert(IssuerVault.Unauthorized.selector);
        banded.launchAtV3Reference(FEE, approval);

        registry.setApproved(PRIMARY, false);
        vm.expectRevert(IssuerVault.NotOperating.selector);
        _launch(approval);
        _assertUnlaunched();

        registry.setApproved(PRIMARY, true);
        vm.warp(approval.deadline + 1);
        vm.expectRevert(abi.encodeWithSelector(BandedIssuerVault.LaunchPriceExpired.selector, approval.deadline));
        _launch(approval);
        _assertUnlaunched();
    }

    function testMismatchedPoolPairFeeAndUnavailableSpotFailClosed() public {
        BandedIssuerVault.V3LaunchReference memory approval = _approval(ONE, 0);
        approval.poolFee = V3_FEE + 1;
        vm.expectRevert(BandedIssuerVault.InvalidLaunchReference.selector);
        _launch(approval);

        approval.poolFee = V3_FEE;
        approval.pool = address(new FixtureV3ReferencePool(token1, token0, ONE));
        referenceFactory.setPool(token0, token1, V3_FEE, approval.pool);
        vm.expectRevert(BandedIssuerVault.InvalidLaunchReference.selector);
        _launch(approval);

        approval.pool = address(referencePool);
        referenceFactory.setPool(token0, token1, V3_FEE, approval.pool);
        referencePool.setState(ONE, 0, true);
        vm.expectRevert(BandedIssuerVault.InvalidLaunchReference.selector);
        _launch(approval);

        referencePool.setState(ONE, 1, false);
        vm.expectRevert(BandedIssuerVault.InvalidLaunchReference.selector);
        _launch(approval);
        _assertUnlaunched();
    }

    function testIsolatedSyntheticPairUsesExplicitPriceWithoutAReference() public {
        referenceFactory.setPool(token0, token1, V3_FEE, address(0));
        BandedIssuerVault.V3LaunchReference memory approval = _approval(ONE, 0);
        approval.pool = address(0);
        vm.expectRevert(BandedIssuerVault.InvalidLaunchReference.selector);
        _launch(approval);
        _assertUnlaunched();

        vm.prank(ISSUER);
        vault.launch(ONE, FEE);
        _assertPrice(ONE);
    }

    function _approval(uint160 anchor, uint16 maxDriftBps) private view returns (BandedIssuerVault.V3LaunchReference memory) {
        return BandedIssuerVault.V3LaunchReference(address(referenceFactory), address(referencePool), V3_FEE,
            anchor, maxDriftBps, uint64(block.timestamp + 5 minutes));
    }

    function _launch(BandedIssuerVault.V3LaunchReference memory approval) private returns (uint160) {
        vm.prank(ISSUER);
        return banded.launchAtV3Reference(FEE, approval);
    }

    function _assertUnlaunched() private view {
        (uint160 price,,,) = manager.getSlot0(PoolId.wrap(id));
        assertEq(price, 0);
        assertFalse(vault.launched());
        assertEq(asset.balanceOf(address(vault)), INVENTORY);
        assertEq(quote.balanceOf(address(vault)), INVENTORY);
    }

    function _assertPrice(uint160 expected) private view {
        (uint160 price, int24 tick,, uint24 fee) = manager.getSlot0(PoolId.wrap(id));
        assertEq(price, expected);
        assertEq(tick, TickMath.getTickAtSqrtPrice(expected));
        assertEq(fee, FEE);
        assertTrue(vault.launched());
    }
}
