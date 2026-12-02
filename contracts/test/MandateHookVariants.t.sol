// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {TwoPoolLifecycleTest} from "./TwoPoolLifecycle.t.sol";
import {MandateHookInputFee, MandateHookTransient, MandateHookTransientInputFee} from "../src/MandateHookVariants.sol";

contract MandateHookInputFeeTest is TwoPoolLifecycleTest {
    function _hookCreationCode() internal pure override returns (bytes memory) {
        return type(MandateHookInputFee).creationCode;
    }
}

contract MandateHookTransientTest is TwoPoolLifecycleTest {
    function _hookCreationCode() internal pure override returns (bytes memory) {
        return type(MandateHookTransient).creationCode;
    }
}

contract MandateHookTransientInputFeeTest is TwoPoolLifecycleTest {
    function _hookCreationCode() internal pure override returns (bytes memory) {
        return type(MandateHookTransientInputFee).creationCode;
    }
}
