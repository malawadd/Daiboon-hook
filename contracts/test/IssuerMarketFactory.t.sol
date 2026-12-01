// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {BandedIssuerMarketFactory} from "../src/BandedIssuerMarketFactory.sol";
import {BandedIssuerVault} from "../src/BandedIssuerVault.sol";
import {IssuerMarketFactory, IssuerMarketRegistration, IssuerVaultDeployer} from "../src/IssuerMarketFactory.sol";
import {IssuerVault} from "../src/IssuerVault.sol";
import {MandateHook} from "../src/MandateHook.sol";
import {OperatorRegistry} from "../src/OperatorRegistry.sol";
import {DemoERC20} from "../src/demo/DemoERC20.sol";

contract IssuerMarketFactoryTest is Test {
    uint160 private constant HOOK_MASK = 0x3fff;
    address private constant ISSUER = address(0x1001);
    address private constant OTHER_ISSUER = address(0x1002);
    IssuerMarketFactory private factory;
    PoolManager private manager;
    OperatorRegistry private registry;
    IssuerMarketRegistration.PoolConfig private config;

    function setUp() public {
        manager = new PoolManager(address(this));
        registry = new OperatorRegistry(address(this));
        factory = new IssuerMarketFactory(manager, registry);
        config = IssuerMarketRegistration.PoolConfig({
            asset: address(new DemoERC20("Issuer Asset", "ASSET", 6)),
            quote: address(new DemoERC20("Demo Quote", "QUOTE", 6)),
            tickSpacing: 60,
            minimumTick: -12_000,
            maximumTick: 12_000,
            liquidityLimit: 1_000_000e6,
            minimumFunding0: 100_000e6,
            minimumFunding1: 100_000e6,
            budget: 20_000e6,
            validUntil: uint64(block.timestamp + 30 days),
            minFee: 500,
            maxFee: 20_000
        });
    }

    function testIssuerCanRepeatMarketAndCannotReuseMinedAddress() public {
        bytes32 firstSalt = _mine(factory, ISSUER, 0);
        bytes32 secondSalt = _mine(factory, ISSUER, uint256(firstSalt) + 1);
        vm.startPrank(ISSUER);
        (MandateHook firstHook, IssuerVault firstVault) = factory.deployAndRegister(config, firstSalt);
        vm.expectRevert(abi.encodeWithSelector(IssuerMarketRegistration.HookAlreadyDeployed.selector, address(firstHook)));
        factory.deployAndRegister(config, firstSalt);
        (MandateHook secondHook, IssuerVault secondVault) = factory.deployAndRegister(config, secondSalt);
        vm.stopPrank();

        _assertMarket(firstHook, firstVault, ISSUER);
        _assertMarket(secondHook, secondVault, ISSUER);
        assertNotEq(firstVault.poolId(), secondVault.poolId());
        assertNotEq(address(firstVault), address(secondVault));
        assertEq(address(firstHook), factory.predictHook(ISSUER, config.quote, firstSalt));
        assertNotEq(address(firstHook), factory.predictHook(OTHER_ISSUER, config.quote, firstSalt));

        bytes32 otherSalt = _mine(factory, OTHER_ISSUER, 0);
        vm.prank(OTHER_ISSUER);
        (MandateHook otherHook, IssuerVault otherVault) = factory.deployAndRegister(config, otherSalt);
        _assertMarket(otherHook, otherVault, OTHER_ISSUER);
        assertNotEq(firstVault.poolId(), otherVault.poolId());
    }

    function testOnlyFactoryHasHookRegistrationAndItsVaultDeployer() public {
        bytes32 salt = _mine(factory, ISSUER, 0);
        vm.prank(ISSUER);
        (MandateHook hook, IssuerVault vault) = factory.deployAndRegister(config, salt);
        PoolKey memory key = _poolKey(vault);
        IssuerVaultDeployer deployer = factory.vaultDeployer();
        bytes32 poolId = vault.poolId();

        vm.startPrank(ISSUER);
        vm.expectRevert(MandateHook.Unauthorized.selector);
        hook.registerPool(key, address(vault), config.budget, config.validUntil, config.minFee, config.maxFee);
        vm.expectRevert(IssuerVaultDeployer.Unauthorized.selector);
        deployer.deploy(config, manager, OTHER_ISSUER, registry, key);
        vm.stopPrank();

        vm.prank(OTHER_ISSUER);
        vm.expectRevert(MandateHook.Unauthorized.selector);
        hook.setPaused(poolId, true);
        vm.prank(ISSUER);
        hook.setPaused(poolId, true);
        (,,,,,,,, bool paused) = hook.policies(poolId);
        assertTrue(paused);
    }

    function testBadPolicyRollsBackHookCreation() public {
        bytes32 salt = _mine(factory, ISSUER, 0);
        address planned = factory.predictHook(ISSUER, config.quote, salt);
        IssuerMarketRegistration.PoolConfig memory badConfig = config;
        badConfig.validUntil = uint64(block.timestamp);
        vm.startPrank(ISSUER);
        vm.expectRevert(MandateHook.BadConfiguration.selector);
        factory.deployAndRegister(badConfig, salt);
        assertEq(planned.code.length, 0);
        (MandateHook hook, IssuerVault vault) = factory.deployAndRegister(config, salt);
        vm.stopPrank();
        assertEq(address(hook), planned);
        _assertMarket(hook, vault, ISSUER);
    }

    function testBandedMarketUsesApprovedVaultWithExactSelectedBand() public {
        BandedIssuerMarketFactory banded = new BandedIssuerMarketFactory(manager, registry);
        BandedIssuerMarketFactory.Band memory band = BandedIssuerMarketFactory.Band(-6000, 6000, 100_000e6);
        bytes32 salt = _mine(banded, ISSUER, 0);
        vm.prank(ISSUER);
        (MandateHook hook, BandedIssuerVault vault) = banded.deployAndRegister(config, band, salt);
        _assertMarket(hook, vault, ISSUER);
        assertEq(hook.curator(), address(banded));
        assertEq(vault.bandLower(), band.lower);
        assertEq(vault.bandUpper(), band.upper);
        assertEq(vault.liquidityFloor(), band.liquidityFloor);
    }

    function _assertMarket(MandateHook hook, IssuerVault vault, address expectedIssuer) private view {
        assertEq(address(hook.manager()), address(manager));
        assertEq(address(vault.manager()), address(manager));
        assertEq(address(vault.registry()), address(registry));
        assertEq(address(vault.hook()), address(hook));
        assertEq(vault.issuer(), expectedIssuer);
        assertEq(uint160(address(hook)) & HOOK_MASK, hook.REQUIRED_FLAGS());
        (address issuer, address registeredVault, uint256 budget, int256 netOutflow,
            uint64 validUntil, uint24 minFee, uint24 maxFee, bool initialized, bool paused) = hook.policies(vault.poolId());
        assertEq(issuer, expectedIssuer);
        assertEq(registeredVault, address(vault));
        assertEq(budget, config.budget);
        assertEq(netOutflow, 0);
        assertEq(validUntil, config.validUntil);
        assertEq(minFee, config.minFee);
        assertEq(maxFee, config.maxFee);
        assertFalse(initialized);
        assertFalse(paused);
    }

    function _poolKey(IssuerVault vault) private view returns (PoolKey memory key) {
        (key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks) = vault.key();
    }

    function _mine(IssuerMarketRegistration registration, address issuer, uint256 start) private view returns (bytes32) {
        bytes32 initHash = registration.hookInitCodeHash(config.quote);
        uint160 flags = registration.REQUIRED_HOOK_FLAGS();
        for (uint256 i = start; i < start + 2_000_000; ++i) {
            bytes32 salt = bytes32(i);
            address hook = address(uint160(uint256(keccak256(abi.encodePacked(
                bytes1(0xff), address(registration), keccak256(abi.encodePacked(issuer, salt)), initHash
            )))));
            if (uint160(hook) & HOOK_MASK == flags) return salt;
        }
        revert("salt search exhausted");
    }
}
