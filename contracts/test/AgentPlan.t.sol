// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;
import {MarketLifecycleTest} from "./MarketLifecycle.t.sol";
import {IssuerVault} from "../src/IssuerVault.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {LaunchAsset} from "../src/demo/LaunchAsset.sol";

contract AgentPlanTest is MarketLifecycleTest {
    using StateLibrary for IPoolManager;
    function testAgentPlan_AtomicRangeAndFeeThenReplayRejection() public {
        IssuerVault.PositionChange[] memory changes = new IssuerVault.PositionChange[](2);
        changes[0] = IssuerVault.PositionChange(-6000, 6000, -int256(uint256(LIQUIDITY)), 0, 0, 0, 0);
        changes[1] = IssuerVault.PositionChange(-3000, 3000, int256(uint256(LIQUIDITY)), type(uint128).max, type(uint128).max, 0, 0);
        uint64 epoch = vault.operatorEpoch(); bytes32 terms = vault.termsHash();
        vm.prank(operatorA); vault.executePlan(keccak256("first"), epoch, terms, uint64(block.timestamp + 60), 0, 5000, changes);
        assertEq(vault.planNonce(), 1); assertEq(vault.positionCount(), 1);
        IssuerVault.PositionView[] memory positions = vault.getPositions(); assertEq(positions[0].lower, -3000); assertEq(positions[0].upper, 3000);
        (,,,uint24 fee) = IPoolManager(address(manager)).getSlot0(PoolId.wrap(id)); assertEq(fee, 5000);
        vm.prank(operatorA); vm.expectRevert(IssuerVault.NotOperating.selector);
        vault.executePlan(keccak256("first"), epoch, terms, uint64(block.timestamp + 60), 0, 5000, changes);
    }
    function testAgentPlan_FailedRangeRollsBackFeeAndNonce() public {
        uint64 epoch = vault.operatorEpoch(); bytes32 terms = vault.termsHash();
        vm.prank(operatorA); vm.expectRevert();
        vault.executePlan(keccak256("bad-range"), epoch, terms, uint64(block.timestamp + 60), 0, 7000, _change(-12060, 6000, 100));
        (,,,uint24 fee) = IPoolManager(address(manager)).getSlot0(PoolId.wrap(id)); assertEq(fee, 3000);
        assertEq(vault.planNonce(), 0); assertEq(vault.totalLiquidity(), LIQUIDITY);
    }
    function testAgentPlan_ChangedEpochRejectsCurrentOperatorOldPlan() public {
        uint64 epoch = vault.operatorEpoch(); bytes32 oldTerms = vault.termsHash();
        vm.prank(issuer); vault.activateFallback();
        vm.prank(operatorB); vm.expectRevert(IssuerVault.NotOperating.selector);
        vault.executePlan(keccak256("old"), epoch, oldTerms, uint64(block.timestamp + 60), 0, 3000, new IssuerVault.PositionChange[](0));
    }
    function testAgentPlan_ExpiredPlanCannotWrite() public {
        uint64 epoch = vault.operatorEpoch(); bytes32 terms = vault.termsHash(); uint64 deadline = uint64(vm.getBlockTimestamp());
        vm.warp(uint256(deadline) + 1);
        vm.prank(operatorA); vm.expectRevert(IssuerVault.NotOperating.selector);
        vault.executePlan(keccak256("expired"), epoch, terms, deadline, 0, 3000, new IssuerVault.PositionChange[](0));
    }
    function testAgentPlan_CollectedFeesComeFromActualLiquidityModification() public {
        _in(1000e6); assertEq(vault.collectedFees0(), 0); assertEq(vault.collectedFees1(), 0);
        vm.prank(issuer); vault.closeAllPositions(0, 0);
        assertGt(vault.collectedFees0() + vault.collectedFees1(), 0);
        uint256 fees = vault.collectedFees0() + vault.collectedFees1();
        vm.prank(issuer); vault.closeAllPositions(0, 0);
        assertEq(vault.collectedFees0() + vault.collectedFees1(), fees);
    }
    function testAgentPlan_LaunchAssetSupplyCannotBeMintedAgain() public {
        LaunchAsset token = new LaunchAsset("Finite", "FIN", issuer, 100e6);
        vm.prank(issuer); token.transfer(trader, 25e6);
        assertEq(token.totalSupply(), token.balanceOf(issuer) + token.balanceOf(trader));
        (bool success,) = address(token).call(abi.encodeWithSignature("mint(address,uint256)", trader, 1e6));
        assertFalse(success); assertEq(token.totalSupply(), 100e6);
    }
}
