// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {BandedIssuerVault} from "./BandedIssuerVault.sol";
import {IssuerMarketRegistration} from "./IssuerMarketFactory.sol";
import {MandateHook} from "./MandateHook.sol";
import {OperatorRegistry} from "./OperatorRegistry.sol";

/// @notice Issuer-authorized registration with an immutable operating band and liquidity floor.
contract BandedIssuerMarketFactory is IssuerMarketRegistration {
    struct Band {
        int24 lower;
        int24 upper;
        uint128 liquidityFloor;
    }

    BandedIssuerVaultDeployer public immutable vaultDeployer;

    constructor(IPoolManager manager_, OperatorRegistry registry_) IssuerMarketRegistration(manager_, registry_) {
        vaultDeployer = new BandedIssuerVaultDeployer();
    }

    function deployAndRegister(PoolConfig calldata config, Band calldata band, bytes32 salt)
        external returns (MandateHook hook, BandedIssuerVault vault)
    {
        PoolKey memory key;
        (hook, key) = _deployHook(config, salt);
        vault = vaultDeployer.deploy(config, band, manager, msg.sender, registry, key);
        _register(config, key, hook, vault);
    }
}

/// @dev The registration factory creates and fixes the deployer in its constructor.
contract BandedIssuerVaultDeployer {
    address public immutable factory = msg.sender;

    error Unauthorized();

    function deploy(
        IssuerMarketRegistration.PoolConfig calldata config,
        BandedIssuerMarketFactory.Band calldata band,
        IPoolManager manager,
        address issuer,
        OperatorRegistry registry,
        PoolKey calldata key
    ) external returns (BandedIssuerVault vault) {
        if (msg.sender != factory) revert Unauthorized();
        vault = new BandedIssuerVault(manager, issuer, registry, key, config.minimumTick, config.maximumTick,
            config.liquidityLimit, config.minimumFunding0, config.minimumFunding1, band.lower, band.upper, band.liquidityFloor);
    }
}
