// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BandedIssuerMarketFactory} from "./BandedIssuerMarketFactory.sol";
import {MandateHook} from "./MandateHook.sol";
import {MandateHookTransientInputFee} from "./MandateHookVariants.sol";
import {OperatorRegistry} from "./OperatorRegistry.sol";

/// @notice Registers new issuer markets on EIP-1153 networks with a fixed, gas-optimized hook implementation.
contract TransientBandedIssuerMarketFactory is BandedIssuerMarketFactory {
    constructor(IPoolManager manager_, OperatorRegistry registry_) BandedIssuerMarketFactory(manager_, registry_) {}

    function hookInitCodeHash(address quote) public view override returns (bytes32) {
        return keccak256(abi.encodePacked(type(MandateHookTransientInputFee).creationCode, abi.encode(manager, address(this), quote)));
    }

    function _createHook(bytes32 scopedSalt, Currency quote) internal override returns (MandateHook) {
        return new MandateHookTransientInputFee{salt: scopedSalt}(manager, address(this), quote);
    }
}
