// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {MarketLifecycleTest} from "./MarketLifecycle.t.sol";
import {IssuerVault} from "../src/IssuerVault.sol";
import {ServiceEscrow} from "../src/ServiceEscrow.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

/// @notice Trial-only approved operator. The unmodified vault recognizes the wrapper as its operator.
contract BandTrialOperator {
    using StateLibrary for IPoolManager;

    struct Plan {
        bytes32 id;
        bytes32 openingState;
        bytes32 terms;
        uint64 epoch;
        uint64 nonce;
        uint64 deadline;
        uint24 fee;
        int24 lower;
        int24 upper;
        uint128 floor;
    }

    struct Signature { uint8 v; bytes32 r; bytes32 s; }

    error Unauthorized();
    error UnverifiedState();
    error BelowBandFloor(int24 tick, uint256 observed, uint128 required);

    IssuerVault public immutable vault;
    address public immutable administrator;
    address public immutable issuerSigner;
    bool public immutable enforceBand;

    constructor(IssuerVault vault_, address administrator_, address issuerSigner_, bool enforceBand_) {
        vault = vault_;
        administrator = administrator_;
        issuerSigner = issuerSigner_;
        enforceBand = enforceBand_;
    }

    function accept(ServiceEscrow escrow) external {
        if (msg.sender != administrator) revert Unauthorized();
        escrow.acceptAgreement(0);
        vault.acceptOperator();
    }

    function stateHash() public view returns (bytes32) {
        bytes32 pool = vault.poolId();
        (uint160 price, int24 tick, uint24 protocolFee, uint24 lpFee) = vault.manager().getSlot0(PoolId.wrap(pool));
        return keccak256(abi.encode(price, tick, protocolFee, lpFee, vault.hook().remainingAllowance(pool), vault.getPositions()));
    }

    function signingDigest(Plan calldata plan, IssuerVault.PositionChange[] calldata changes) public view returns (bytes32) {
        bytes32 payload = keccak256(abi.encode(block.chainid, address(this), address(vault), vault.poolId(), plan, changes));
        return keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", payload));
    }

    function execute(Plan calldata plan, IssuerVault.PositionChange[] calldata changes, Signature calldata signature) external {
        if (msg.sender != administrator || ecrecover(signingDigest(plan, changes), signature.v, signature.r, signature.s) != issuerSigner)
            revert Unauthorized();
        if (plan.openingState != stateHash() || block.timestamp > plan.deadline || plan.floor == 0
            || plan.lower < vault.minimumTick() || plan.upper > vault.maximumTick() || plan.lower >= plan.upper)
            revert UnverifiedState();

        vault.executePlan(plan.id, plan.epoch, plan.terms, plan.deadline, plan.nonce, plan.fee, changes);
        if (!enforceBand) return;

        IssuerVault.PositionView[] memory positions = vault.getPositions();
        IPoolManager manager = vault.manager();
        PoolId pool = PoolId.wrap(vault.poolId());
        for (uint256 i; i < positions.length; ++i) {
            IssuerVault.PositionView memory position = positions[i];
            (uint128 actual,,) = manager.getPositionInfo(pool, address(vault), position.lower, position.upper, bytes32(0));
            if (actual != position.liquidity) revert UnverifiedState();
        }

        _checkTick(positions, plan.lower, plan.floor);
        // Covering liquidity can only fall where a position ends. The band is half-open.
        for (uint256 i; i < positions.length; ++i) {
            int24 end = positions[i].upper;
            if (end > plan.lower && end < plan.upper) _checkTick(positions, end, plan.floor);
        }
    }

    function _checkTick(IssuerVault.PositionView[] memory positions, int24 tick, uint128 floor) private pure {
        uint256 liquidity;
        for (uint256 i; i < positions.length; ++i) {
            IssuerVault.PositionView memory position = positions[i];
            if (position.lower <= tick && tick < position.upper) liquidity += position.liquidity;
        }
        if (liquidity < floor) revert BelowBandFloor(tick, liquidity, floor);
    }
}

contract OperatorBandTrialTest is MarketLifecycleTest {
    using StateLibrary for IPoolManager;

    uint128 private constant FLOOR = 200_000e6;
    int24 private constant LOWER = -360;
    int24 private constant UPPER = 360;
    uint256 private constant ISSUER_SIGNER_KEY = 0xbad0127;

    function testBand_CompletePlanMatchesControlAndDirectHolderReceipt() public {
        uint256 snapshot = vm.snapshotState();
        IssuerVault.PositionChange[] memory moves = _replacement(-60, -60, FLOOR);
        BandTrialOperator control = _appoint(false);
        uint256 controlGas = _run(control, moves);
        bytes32 controlState = control.stateHash();
        uint256 controlAsset = asset.balanceOf(address(vault));
        uint256 controlQuote = quote.balanceOf(address(vault));
        uint256 controlCredit = _sellAsset();

        assertTrue(vm.revertToStateAndDelete(snapshot));
        BandTrialOperator guard = _appoint(true);
        uint256 guardGas = _run(guard, moves);
        assertEq(guard.stateHash(), controlState);
        assertEq(asset.balanceOf(address(vault)), controlAsset);
        assertEq(quote.balanceOf(address(vault)), controlQuote);
        (,,, uint24 fee) = IPoolManager(address(manager)).getSlot0(PoolId.wrap(id));
        assertEq(fee, 4200);
        assertEq(vault.totalLiquidity(), FLOOR * 2);
        assertEq(vault.positionCount(), 2);
        assertEq(vault.planNonce(), 1);
        assertEq(_sellAsset(), controlCredit);
        emit log_named_uint("control signed wrapper call gas", controlGas);
        emit log_named_uint("guard signed wrapper call gas", guardGas);
        emit log_named_uint("matched holder quote credit raw", controlCredit);
    }

    function testBand_CurrentTickControlPassesWhileInternalGapRollsBack() public {
        uint256 snapshot = vm.snapshotState();
        IssuerVault.PositionChange[] memory moves = _replacement(-240, -180, FLOOR);
        BandTrialOperator control = _appoint(false);
        _run(control, moves);
        assertEq(IPoolManager(address(manager)).getLiquidity(PoolId.wrap(id)), FLOOR);
        assertEq(vault.planNonce(), 1);
        assertEq(vault.positionCount(), 2);

        assertTrue(vm.revertToStateAndDelete(snapshot));
        BandTrialOperator guard = _appoint(true);
        _reject(guard, moves, -240, 0);
    }

    function testBand_OneLiquidityUnitBelowFloorRollsBack() public {
        BandTrialOperator guard = _appoint(true);
        _reject(guard, _replacement(-60, -60, FLOOR - 1), LOWER, FLOOR - 1);
    }

    function testBand_FinalRemovalRollsBack() public {
        BandTrialOperator guard = _appoint(true);
        _reject(guard, _change(-6000, 6000, -int256(uint256(LIQUIDITY))), LOWER, 0);
    }

    function testBand_OverlappingLiquidityAddsInsideTheBand() public {
        BandTrialOperator guard = _appoint(true);
        IssuerVault.PositionChange[] memory moves = new IssuerVault.PositionChange[](5);
        moves[0] = _move(-6000, 6000, -int256(uint256(LIQUIDITY)));
        moves[1] = _move(-600, 600, int256(uint256(FLOOR / 2)));
        moves[2] = _move(-600, 0, int256(uint256(FLOOR / 2)));
        moves[3] = _move(0, 600, int256(uint256(FLOOR / 2)));
        // Ends at the lower band boundary and contributes no coverage in the band.
        moves[4] = _move(-720, LOWER, 60);
        _run(guard, moves);
        assertEq(vault.positionCount(), 4);
        assertEq(IPoolManager(address(manager)).getLiquidity(PoolId.wrap(id)), FLOOR);
    }

    function testBand_SignatureBindsFeeBandPlanAndOpeningState() public {
        BandTrialOperator guard = _appoint(true);
        IssuerVault.PositionChange[] memory moves = _replacement(-60, -60, FLOOR);
        (BandTrialOperator.Plan memory plan, BandTrialOperator.Signature memory sig) = _sign(guard, moves);
        ++plan.fee;
        vm.expectRevert(BandTrialOperator.Unauthorized.selector); guard.execute(plan, moves, sig);
        --plan.fee;
        plan.lower += 60;
        vm.expectRevert(BandTrialOperator.Unauthorized.selector); guard.execute(plan, moves, sig);
        plan.lower -= 60;
        --moves[1].liquidityDelta;
        vm.expectRevert(BandTrialOperator.Unauthorized.selector); guard.execute(plan, moves, sig);
        ++moves[1].liquidityDelta;
        _sellAsset();
        vm.expectRevert(BandTrialOperator.UnverifiedState.selector); guard.execute(plan, moves, sig);
        assertEq(vault.planNonce(), 0);
    }

    function testBand_ExpiredAndReplayedPlansAreRefused() public {
        BandTrialOperator guard = _appoint(true);
        IssuerVault.PositionChange[] memory noPositionChange = new IssuerVault.PositionChange[](0);
        (BandTrialOperator.Plan memory expired, BandTrialOperator.Signature memory expiredSig) = _sign(guard, noPositionChange);
        vm.warp(expired.deadline + 1);
        vm.expectRevert(BandTrialOperator.UnverifiedState.selector); guard.execute(expired, noPositionChange, expiredSig);

        (BandTrialOperator.Plan memory feeChange,) = _sign(guard, noPositionChange);
        // Keep the opening-state hash equal across execution to exercise the vault nonce directly.
        feeChange.fee = 3000;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ISSUER_SIGNER_KEY, guard.signingDigest(feeChange, noPositionChange));
        BandTrialOperator.Signature memory sig = BandTrialOperator.Signature(v, r, s);
        guard.execute(feeChange, noPositionChange, sig);
        vm.expectRevert(IssuerVault.NotOperating.selector); guard.execute(feeChange, noPositionChange, sig);
        assertEq(vault.planNonce(), 1);
    }

    function testBand_StandbyAndPausedIssuerRecoveryStayIndependent() public {
        BandTrialOperator guard = _appoint(true);
        IssuerVault.PositionChange[] memory moves = _replacement(-60, -60, FLOOR);
        (BandTrialOperator.Plan memory plan, BandTrialOperator.Signature memory sig) = _sign(guard, moves);
        vm.prank(issuer); vault.activateFallback();
        assertEq(vault.operator(), operatorB);
        vm.expectRevert(IssuerVault.Unauthorized.selector); guard.execute(plan, moves, sig);
        vm.prank(operatorB); vault.modifyPositions(_change(-6000, 6000, -int256(uint256(LIQUIDITY - FLOOR + 1))));
        assertEq(vault.totalLiquidity(), FLOOR - 1);

        uint256 issuerAsset = asset.balanceOf(issuer);
        uint256 issuerQuote = quote.balanceOf(issuer);
        vm.startPrank(issuer);
        hook.setPaused(id, true);
        vault.closeAllPositions(1, 1);
        vault.withdraw(address(asset), asset.balanceOf(address(vault)), issuer);
        vault.withdraw(address(quote), quote.balanceOf(address(vault)), issuer);
        vm.stopPrank();
        assertEq(vault.totalLiquidity(), 0);
        assertGt(asset.balanceOf(issuer), issuerAsset);
        assertGt(quote.balanceOf(issuer), issuerQuote);
    }

    function _appoint(bool enforce) private returns (BandTrialOperator operator) {
        operator = new BandTrialOperator(vault, address(this), vm.addr(ISSUER_SIGNER_KEY), enforce);
        registry.setApproved(address(operator), true);
        ServiceEscrow service = new ServiceEscrow(issuer, address(quote));
        quote.mint(issuer, 3_000e6);
        vm.startPrank(issuer);
        quote.approve(address(service), 3_000e6);
        service.fund(3_000e6);
        service.setController(address(vault));
        service.createAgreement(id, address(operator), 2_400e6, uint64(block.timestamp), uint64(block.timestamp + 1 days));
        service.createAgreement(id, operatorB, 600e6, uint64(block.timestamp), uint64(block.timestamp + 1 days));
        vault.configureService(service, 0);
        vault.proposeOperator(address(operator));
        vault.proposeFallback(operatorB, 1);
        vm.stopPrank();
        operator.accept(service);
        vm.startPrank(operatorB);
        service.acceptAgreement(1);
        vault.acceptFallback();
        vm.stopPrank();
    }

    function _sign(BandTrialOperator operator, IssuerVault.PositionChange[] memory moves)
        private view returns (BandTrialOperator.Plan memory plan, BandTrialOperator.Signature memory signature) {
        plan = BandTrialOperator.Plan(keccak256(abi.encode(moves)), operator.stateHash(), vault.termsHash(),
            vault.operatorEpoch(), vault.planNonce(), uint64(block.timestamp + 30), 4200, LOWER, UPPER, FLOOR);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ISSUER_SIGNER_KEY, operator.signingDigest(plan, moves));
        signature = BandTrialOperator.Signature(v, r, s);
    }

    function _run(BandTrialOperator operator, IssuerVault.PositionChange[] memory moves) private returns (uint256) {
        (BandTrialOperator.Plan memory plan, BandTrialOperator.Signature memory sig) = _sign(operator, moves);
        uint256 gasBefore = gasleft();
        operator.execute(plan, moves, sig);
        return gasBefore - gasleft();
    }

    function _reject(BandTrialOperator guard, IssuerVault.PositionChange[] memory moves, int24 tick, uint128 amount) private {
        (BandTrialOperator.Plan memory plan, BandTrialOperator.Signature memory sig) = _sign(guard, moves);
        uint256 assetBefore = asset.balanceOf(address(vault));
        uint256 quoteBefore = quote.balanceOf(address(vault));
        vm.expectRevert(abi.encodeWithSelector(BandTrialOperator.BelowBandFloor.selector, tick, uint256(amount), FLOOR));
        guard.execute(plan, moves, sig);
        assertEq(guard.stateHash(), plan.openingState);
        assertEq(vault.planNonce(), 0);
        assertEq(vault.totalLiquidity(), LIQUIDITY);
        assertEq(vault.positionCount(), 1);
        assertEq(IPoolManager(address(manager)).getLiquidity(PoolId.wrap(id)), LIQUIDITY);
        assertEq(asset.balanceOf(address(vault)), assetBefore);
        assertEq(quote.balanceOf(address(vault)), quoteBefore);
    }

    function _replacement(int24 leftEnd, int24 rightStart, uint128 leftLiquidity)
        private pure returns (IssuerVault.PositionChange[] memory moves) {
        moves = new IssuerVault.PositionChange[](3);
        moves[0] = _move(-6000, 6000, -int256(uint256(LIQUIDITY)));
        moves[1] = _move(-600, leftEnd, int256(uint256(leftLiquidity)));
        moves[2] = _move(rightStart, 600, int256(uint256(FLOOR)));
    }

    function _move(int24 lower, int24 upper, int256 delta) private pure returns (IssuerVault.PositionChange memory) {
        return IssuerVault.PositionChange(lower, upper, delta, type(uint128).max, type(uint128).max, 0, 0);
    }

    function _sellAsset() private returns (uint256 credit) {
        bool zeroForOne = Currency.unwrap(key.currency0) == address(asset);
        uint256 assetBefore = asset.balanceOf(trader);
        uint256 quoteBefore = quote.balanceOf(trader);
        vm.prank(trader);
        router.swap(key, SwapParams(zeroForOne, -35e6, zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1),
            35e6, 1, block.timestamp);
        assertEq(assetBefore - asset.balanceOf(trader), 35e6);
        credit = quote.balanceOf(trader) - quoteBefore;
        assertGt(credit, 0);
    }
}
