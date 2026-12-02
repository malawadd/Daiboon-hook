// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {IssuerVault} from "./IssuerVault.sol";
import {MandateHook} from "./MandateHook.sol";
import {OperatorRegistry} from "./OperatorRegistry.sol";

abstract contract IssuerMarketRegistration {
    uint160 public constant REQUIRED_HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG
        | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG;

    struct PoolConfig {
        address asset;
        address quote;
        int24 tickSpacing;
        int24 minimumTick;
        int24 maximumTick;
        uint128 liquidityLimit;
        uint128 minimumFunding0;
        uint128 minimumFunding1;
        uint256 budget;
        uint64 validUntil;
        uint24 minFee;
        uint24 maxFee;
    }

    IPoolManager public immutable manager;
    OperatorRegistry public immutable registry;

    error BadConfiguration();
    error InvalidHookSalt();
    error HookAlreadyDeployed(address hook);
    event MarketRegistered(bytes32 indexed poolId, address indexed issuer, address indexed vault, address hook);

    constructor(IPoolManager manager_, OperatorRegistry registry_) {
        if (address(manager_).code.length == 0 || address(registry_).code.length == 0) revert BadConfiguration();
        manager = manager_;
        registry = registry_;
    }

    function hookInitCodeHash(address quote) public view virtual returns (bytes32) {
        return keccak256(abi.encodePacked(type(MandateHook).creationCode, abi.encode(manager, address(this), quote)));
    }

    function predictHook(address issuer, address quote, bytes32 salt) public view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(
            bytes1(0xff), address(this), _issuerSalt(issuer, salt), hookInitCodeHash(quote)
        )))));
    }

    function _issuerSalt(address issuer, bytes32 salt) private pure returns (bytes32) {
        return keccak256(abi.encodePacked(issuer, salt));
    }

    function _deployHook(PoolConfig calldata config, bytes32 salt) internal returns (MandateHook hook, PoolKey memory key) {
        if (config.asset == config.quote || config.asset.code.length == 0 || config.quote.code.length == 0
            || config.tickSpacing < TickMath.MIN_TICK_SPACING || config.tickSpacing > TickMath.MAX_TICK_SPACING) {
            revert BadConfiguration();
        }

        address predicted = predictHook(msg.sender, config.quote, salt);
        if (uint160(predicted) & Hooks.ALL_HOOK_MASK != REQUIRED_HOOK_FLAGS) revert InvalidHookSalt();
        if (predicted.code.length != 0) revert HookAlreadyDeployed(predicted);

        hook = _createHook(_issuerSalt(msg.sender, salt), Currency.wrap(config.quote));
        (address c0, address c1) = config.asset < config.quote ? (config.asset, config.quote) : (config.quote, config.asset);
        key = PoolKey(Currency.wrap(c0), Currency.wrap(c1), LPFeeLibrary.DYNAMIC_FEE_FLAG, config.tickSpacing, IHooks(address(hook)));
    }

    function _createHook(bytes32 scopedSalt, Currency quote) internal virtual returns (MandateHook) {
        return new MandateHook{salt: scopedSalt}(manager, address(this), quote);
    }

    function _register(PoolConfig calldata config, PoolKey memory key, MandateHook hook, IssuerVault vault) internal {
        hook.registerPool(key, address(vault), config.budget, config.validUntil, config.minFee, config.maxFee);
        emit MarketRegistered(vault.poolId(), msg.sender, address(vault), address(hook));
    }
}

/// @notice Creates a dedicated registered market using the caller as the issuer.
/// @dev The factory is the hook curator and exposes no policy mutation or custom deployment entry point.
contract IssuerMarketFactory is IssuerMarketRegistration {
    IssuerVaultDeployer public immutable vaultDeployer;

    constructor(IPoolManager manager_, OperatorRegistry registry_) IssuerMarketRegistration(manager_, registry_) {
        vaultDeployer = new IssuerVaultDeployer();
    }

    function deployAndRegister(PoolConfig calldata config, bytes32 salt) external returns (MandateHook hook, IssuerVault vault) {
        PoolKey memory key;
        (hook, key) = _deployHook(config, salt);
        vault = vaultDeployer.deploy(config, manager, msg.sender, registry, key);
        _register(config, key, hook, vault);
    }
}

/// @dev Separate to keep factory runtime below the EIP-170 code size limit.
contract IssuerVaultDeployer {
    address public immutable factory = msg.sender;

    error Unauthorized();

    function deploy(
        IssuerMarketRegistration.PoolConfig calldata config,
        IPoolManager manager,
        address issuer,
        OperatorRegistry registry,
        PoolKey calldata key
    ) external returns (IssuerVault vault) {
        if (msg.sender != factory) revert Unauthorized();
        vault = new IssuerVault(manager, issuer, registry, key, config.minimumTick, config.maximumTick,
            config.liquidityLimit, config.minimumFunding0, config.minimumFunding1);
    }
}
