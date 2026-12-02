// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {MarketLifecycleTest} from "./MarketLifecycle.t.sol";
import {IssuerVault} from "../src/IssuerVault.sol";
import {DemoERC20} from "../src/demo/DemoERC20.sol";
import {DemoSwapRouter} from "../src/demo/DemoSwapRouter.sol";
import {ServiceEscrow} from "../src/ServiceEscrow.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {MandateHook} from "../src/MandateHook.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";

/// @notice Disposable issuer planning fixture. No fork URL or live transaction is needed.
contract BudgetPreviewTest is MarketLifecycleTest {
    using PoolIdLibrary for PoolKey;
    error PartialFill();

    function _open(uint256 a, uint256 q, uint256 budget, uint256 bps) private {
        asset = new DemoERC20("Preview asset", "ASSET", 6);
        key.currency0 = Currency.wrap(address(asset) < address(quote) ? address(asset) : address(quote));
        key.currency1 = Currency.wrap(address(asset) < address(quote) ? address(quote) : address(asset));
        id = PoolId.unwrap(key.toId());
        vault = new IssuerVault(manager, issuer, registry, key, -6000, 6000, uint128(type(int128).max), 1, 1);
        uint24 fee = uint24(vm.envOr("DAIBOON_PREVIEW_FEE", uint256(3000)));
        hook.registerPool(key, address(vault), budget, uint64(block.timestamp + 30 days), fee, fee);
        escrow = new ServiceEscrow(issuer, address(quote));
        asset.mint(issuer, a);
        quote.mint(issuer, q + UNIT);
        vm.startPrank(issuer);
        asset.approve(address(vault), a);
        quote.approve(address(vault), q);
        vault.fund(address(asset), a);
        vault.fund(address(quote), q);
        quote.approve(address(escrow), UNIT);
        escrow.fund(UNIT);
        escrow.setController(address(vault));
        escrow.createAgreement(id, operatorA, UNIT, uint64(block.timestamp), uint64(block.timestamp + 30 days));
        vault.configureService(escrow, 0);
        vault.proposeOperator(operatorA);
        vm.stopPrank();
        vm.startPrank(operatorA);
        escrow.acceptAgreement(0);
        vault.acceptOperator();
        vm.stopPrank();
        vm.prank(issuer);
        vault.launch(uint160(1 << 96), fee);
        uint256 perSide = (a < q ? a : q) * bps / 10_000;
        uint256 liquidity = FullMath.mulDiv(perSide, 1 << 96, (1 << 96) - TickMath.getSqrtPriceAtTick(-6000));
        // Leave a liquidity unit for rounding at the symmetric upper tick.
        if (liquidity > 1) {
            vm.prank(operatorA);
            vault.modifyPositions(_change(-6000, 6000, int256(liquidity - 1)));
        }
        asset.mint(trader, type(uint96).max);
        quote.mint(trader, type(uint96).max);
        vm.prank(trader);
        asset.approve(address(router), type(uint256).max);
    }

    function submitOrder(bool sell, uint256 amount, uint256 floor) external returns (uint256) {
        require(msg.sender == address(this));
        bool zeroForOne = (address(asset) == Currency.unwrap(key.currency0)) == sell;
        vm.prank(trader);
        BalanceDelta delta = router.swap(key, SwapParams(zeroForOne, -int256(amount),
            zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1), amount, floor, block.timestamp);
        if (uint256(-int256(zeroForOne ? delta.amount0() : delta.amount1())) != amount) revert PartialFill();
        return uint128(zeroForOne ? delta.amount1() : delta.amount0());
    }

    function refusal(bytes calldata reason) external pure returns (string memory) {
        if (reason.length >= 4) {
            bytes4 selector = bytes4(reason[:4]);
            if (selector == PartialFill.selector) return "partial";
            if (selector == DemoSwapRouter.Slippage.selector) return "minimum";
            if (selector == CustomRevert.WrappedError.selector) {
                (,,bytes memory inner,) = abi.decode(reason[4:], (address, bytes4, bytes, bytes));
                if (bytes4(inner) == MandateHook.BudgetExceeded.selector) return "budget";
            }
        }
        revert("Unrecognized simulation refusal");
    }

    function testBudgetPreview() public {
        uint256[] memory caps = new uint256[](3);
        caps[0] = 5e6; caps[1] = 10e6; caps[2] = 20e6;
        bool custom = vm.envOr("DAIBOON_PREVIEW_CUSTOM", false);
        if (custom) caps = vm.envUint("DAIBOON_PREVIEW_CAPS", ",");
        uint256 a = vm.envOr("DAIBOON_PREVIEW_ASSET", uint256(100_000e6));
        uint256 q = vm.envOr("DAIBOON_PREVIEW_QUOTE", uint256(100_000e6));
        uint256 bps = vm.envOr("DAIBOON_PREVIEW_BPS", uint256(8000));
        uint256[] memory orders = new uint256[](4);
        orders[0] = 5e6; orders[1] = 5e6; orders[2] = 5e6; orders[3] = 1e6;
        uint256[] memory floors = new uint256[](4);
        uint256[] memory buys = new uint256[](4);
        buys[3] = 1;
        if (custom) {
            orders = vm.envUint("DAIBOON_PREVIEW_ORDERS", ",");
            floors = vm.envUint("DAIBOON_PREVIEW_FLOORS", ",");
            buys = vm.envUint("DAIBOON_PREVIEW_BUYS", ",");
        }
        require(orders.length == floors.length && floors.length == buys.length);
        uint256 opening = vm.snapshotState();
        for (uint256 i; i < caps.length; ++i) {
            _open(a, q, caps[i], bps);
            emit log_named_uint("CAP", caps[i]);
            for (uint256 n; n < orders.length; ++n) {
                try this.submitOrder(buys[n] == 0, orders[n], floors[n]) returns (uint256 output) {
                    emit log_named_uint("FILL", output);
                } catch (bytes memory reason) {
                    emit log_named_string("REFUSED", this.refusal(reason));
                }
            }
            vm.prank(issuer);
            vault.closeAllPositions(0, 0);
            emit log_named_uint("ASSET", _recover(asset));
            emit log_named_uint("QUOTE", _recover(quote));
            emit log_named_uint("ALLOWANCE", hook.remainingAllowance(id));
            assertTrue(vm.revertToState(opening));
        }
    }

    function _recover(DemoERC20 token) private returns (uint256 received) {
        uint256 balance = token.balanceOf(address(vault));
        uint256 beforeRecovery = token.balanceOf(issuer);
        vm.prank(issuer);
        vault.withdraw(address(token), balance, issuer);
        received = token.balanceOf(issuer) - beforeRecovery;
        assertEq(received, balance);
        assertEq(token.balanceOf(address(vault)), 0);
    }
}
