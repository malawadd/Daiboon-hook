// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TokenOps, IERC20Minimal} from "./TokenOps.sol";
import {OperatorRegistry} from "./OperatorRegistry.sol";
import {MandateHook} from "./MandateHook.sol";
import {ServiceEscrow} from "./ServiceEscrow.sol";

/// @notice Direct v4 position owner with a limited operator surface. It is not a general
/// treasury wallet. Operators cannot approve spenders, transfer tokens, call arbitrary
/// contracts, create positions in another pool, or change the issuer's mandate budget.
contract IssuerVault is IUnlockCallback {
    using PoolIdLibrary for PoolKey;
    IPoolManager public immutable manager;
    address public immutable issuer;
    OperatorRegistry public immutable registry;
    MandateHook public immutable hook;
    PoolKey public key;
    bytes32 public immutable poolId;
    int24 public immutable minimumTick;
    int24 public immutable maximumTick;
    uint128 public immutable liquidityLimit;
    uint128 public immutable minimumFunding0;
    uint128 public immutable minimumFunding1;
    address public operator;
    address public proposedOperator;
    bytes32 public proposedTermsHash;
    bytes32 public operatorTermsHash;
    address public proposedFallback;
    address public fallbackOperator;
    bytes32 public fallbackTermsHash;
    ServiceEscrow public serviceEscrow;
    uint256 public serviceAgreementId;
    uint256 public fallbackAgreementId;
    uint64 public operatorEpoch;
    uint64 public planNonce;
    uint256 public collectedFees0;
    uint256 public collectedFees1;
    uint128 public totalLiquidity;
    mapping(bytes32 => uint128) public positionLiquidity;
    mapping(bytes32 => bool) private seenPosition;
    mapping(bytes32 => int24) private positionLower;
    mapping(bytes32 => int24) private positionUpper;
    bytes32[] public positionIds;
    bool private entered;
    bool public launched;

    struct PositionChange {
        int24 lower;
        int24 upper;
        int256 liquidityDelta;
        uint256 maxSpend0;
        uint256 maxSpend1;
        uint256 minReceive0;
        uint256 minReceive1;
    }
    struct PositionView { bytes32 id; int24 lower; int24 upper; uint128 liquidity; }
    error Unauthorized();
    error BadConfiguration();
    error Reentered();
    error Slippage();
    error NotOperating();
    event Funded(address indexed funder, address indexed token, uint256 amount);
    event OperatorProposed(address indexed operator, uint64 nextEpoch);
    event OperatorAccepted(address indexed previousOperator, address indexed newOperator, uint64 epoch);
    event OperatorRevoked(address indexed previousOperator, uint64 epoch);
    event FallbackProposed(address indexed candidate);
    event FallbackAccepted(address indexed candidate, bytes32 termsHash);
    event ServiceConfigured(address indexed escrow, uint256 indexed agreementId);
    event PositionChanged(bytes32 indexed positionId, int24 lower, int24 upper, int256 liquidityDelta, int128 amount0, int128 amount1);
    event Withdrawn(address indexed token, address indexed recipient, uint256 amount);
    event PlanExecuted(bytes32 indexed planId, address indexed operator, uint64 nonce);
    event FeesCollected(bytes32 indexed positionId, int128 amount0, int128 amount1);

    constructor(IPoolManager manager_, address issuer_, OperatorRegistry registry_, PoolKey memory key_, int24 minTick_, int24 maxTick_, uint128 limit_, uint128 minimumFunding0_, uint128 minimumFunding1_) {
        if (address(manager_) == address(0) || issuer_ == address(0) || address(registry_) == address(0)
            || key_.currency0 >= key_.currency1 || Currency.unwrap(key_.currency0) == address(0)
            || minTick_ >= maxTick_ || limit_ == 0 || limit_ > uint128(type(int128).max)
            || key_.tickSpacing <= 0 || minimumFunding0_ == 0 || minimumFunding1_ == 0) revert BadConfiguration();
        manager = manager_;
        issuer = issuer_;
        registry = registry_;
        key = key_;
        hook = MandateHook(address(key_.hooks));
        poolId = PoolId.unwrap(key_.toId());
        minimumTick = minTick_;
        maximumTick = maxTick_;
        liquidityLimit = limit_;
        minimumFunding0 = minimumFunding0_;
        minimumFunding1 = minimumFunding1_;
    }

    modifier onlyIssuer() { if (msg.sender != issuer) revert Unauthorized(); _; }
    modifier nonReentrant() { if (entered) revert Reentered(); entered = true; _; entered = false; }

    function fund(address token, uint256 amount) external onlyIssuer nonReentrant {
        if (token != Currency.unwrap(key.currency0) && token != Currency.unwrap(key.currency1)) revert BadConfiguration();
        uint256 beforeBalance = IERC20Minimal(token).balanceOf(address(this));
        TokenOps.transferFrom(token, msg.sender, address(this), amount);
        if (IERC20Minimal(token).balanceOf(address(this)) != beforeBalance + amount) revert BadConfiguration();
        emit Funded(msg.sender, token, amount);
    }

    function launch(uint160 sqrtPriceX96, uint24 fee) external onlyIssuer nonReentrant {
        _launch(sqrtPriceX96, fee);
    }

    function _launch(uint160 sqrtPriceX96, uint24 fee) internal {
        if (launched) revert BadConfiguration();
        if (operator == address(0) || !registry.approved(operator) || operatorTermsHash != termsHash()
            || !serviceEscrow.covers(serviceAgreementId, poolId, operator)) revert NotOperating();
        if (IERC20Minimal(Currency.unwrap(key.currency0)).balanceOf(address(this)) < minimumFunding0
            || IERC20Minimal(Currency.unwrap(key.currency1)).balanceOf(address(this)) < minimumFunding1) revert NotOperating();
        manager.initialize(key, sqrtPriceX96);
        hook.updateFee(key, fee);
        launched = true;
    }

    function configureService(ServiceEscrow escrow_, uint256 agreementId) external onlyIssuer nonReentrant {
        if (address(escrow_).code.length == 0 || escrow_.issuer() != issuer || escrow_.controller() != address(this)
            || escrow_.token() != Currency.unwrap(hook.quote()) || escrow_.providerFor(agreementId) == address(0)) revert BadConfiguration();
        if (address(serviceEscrow) != address(0)) {
            serviceEscrow.cancelAgreement(serviceAgreementId);
            if ((fallbackOperator != address(0) || proposedFallback != address(0)) && fallbackAgreementId != serviceAgreementId)
                serviceEscrow.cancelAgreement(fallbackAgreementId);
        }
        address previous = operator;
        if (previous != address(0)) { emit OperatorRevoked(previous, ++operatorEpoch); }
        operator = address(0);
        proposedOperator = address(0);
        fallbackOperator = address(0);
        proposedFallback = address(0);
        operatorTermsHash = bytes32(0);
        serviceEscrow = escrow_;
        serviceAgreementId = agreementId;
        _afterOperatorChange(previous);
        emit ServiceConfigured(address(escrow_), agreementId);
    }

    function proposeOperator(address next) external onlyIssuer nonReentrant {
        if (next == address(0) || !registry.approved(next) || address(serviceEscrow) == address(0)
            || serviceEscrow.providerFor(serviceAgreementId) != next) revert BadConfiguration();
        proposedOperator = next;
        proposedTermsHash = termsHash();
        emit OperatorProposed(next, operatorEpoch + 1);
    }

    function acceptOperator() external nonReentrant {
        if (msg.sender != proposedOperator || !registry.approved(msg.sender) || proposedTermsHash != termsHash()
            || !serviceEscrow.agreed(serviceAgreementId, poolId, msg.sender)) revert Unauthorized();
        address previous = operator;
        operator = msg.sender;
        operatorTermsHash = proposedTermsHash;
        proposedOperator = address(0);
        ++operatorEpoch;
        _afterOperatorChange(previous);
        emit OperatorAccepted(previous, operator, operatorEpoch);
    }

    function proposeFallback(address next, uint256 agreementId) external onlyIssuer nonReentrant {
        if (next == address(0) || next == operator || next == proposedOperator || agreementId == serviceAgreementId
            || !registry.approved(next) || address(serviceEscrow) == address(0)
            || serviceEscrow.providerFor(agreementId) != next) revert BadConfiguration();
        if ((fallbackOperator != address(0) || proposedFallback != address(0)) && fallbackAgreementId != agreementId
            && fallbackAgreementId != serviceAgreementId) serviceEscrow.cancelAgreement(fallbackAgreementId);
        proposedFallback = next;
        fallbackOperator = address(0);
        fallbackAgreementId = agreementId;
        fallbackTermsHash = _termsHashFor(agreementId);
        emit FallbackProposed(next);
    }

    function acceptFallback() external nonReentrant {
        if (msg.sender != proposedFallback || !registry.approved(msg.sender) || fallbackTermsHash != _termsHashFor(fallbackAgreementId)
            || !serviceEscrow.agreed(fallbackAgreementId, poolId, msg.sender)) revert Unauthorized();
        fallbackOperator = msg.sender;
        proposedFallback = address(0);
        emit FallbackAccepted(msg.sender, fallbackTermsHash);
    }

    /// @notice The issuer explicitly activates a previously accepted fallback. Automatic
    /// performance-based switching is intentionally outside this contract's claims.
    function activateFallback() external onlyIssuer nonReentrant {
        if (fallbackOperator == address(0) || !registry.approved(fallbackOperator) || fallbackTermsHash != _termsHashFor(fallbackAgreementId)
            || !serviceEscrow.covers(fallbackAgreementId, poolId, fallbackOperator)) revert Unauthorized();
        address previous = operator;
        serviceEscrow.cancelAgreement(serviceAgreementId);
        serviceAgreementId = fallbackAgreementId;
        operator = fallbackOperator;
        operatorTermsHash = fallbackTermsHash;
        fallbackOperator = address(0);
        proposedOperator = address(0);
        ++operatorEpoch;
        _afterOperatorChange(previous);
        emit OperatorAccepted(previous, operator, operatorEpoch);
    }

    function revokeOperator() external onlyIssuer nonReentrant {
        address previous = operator;
        if (address(serviceEscrow) != address(0)) serviceEscrow.cancelAgreement(serviceAgreementId);
        operator = address(0);
        proposedOperator = address(0);
        ++operatorEpoch;
        _afterOperatorChange(previous);
        emit OperatorRevoked(previous, operatorEpoch);
    }

    function setFee(uint24 fee) external nonReentrant {
        _authorizedOperator();
        _enforceOperatorPositionPolicy();
        hook.updateFee(key, fee);
    }

    function modifyPositions(PositionChange[] calldata changes) external nonReentrant returns (bytes memory) {
        _authorizedOperator();
        if (!launched || changes.length == 0 || changes.length > 16) revert BadConfiguration();
        // The issuer can always remove liquidity for recovery. Positive changes still
        // need the hook's live mandate, including while made by the issuer.
        if (msg.sender != issuer && !hook.isOperating(poolId)) revert NotOperating();
        bytes memory result = manager.unlock(abi.encode(changes));
        _enforceOperatorPositionPolicy();
        return result;
    }

    /// @notice An atomic typed agent plan. The caller remains the accepted operator;
    /// the plan cannot grant authority or include arbitrary calls. A successful plan
    /// consumes a nonce, while stale terms, epochs and deadlines reject before writes.
    function executePlan(bytes32 planId, uint64 expectedEpoch, bytes32 expectedTerms, uint64 deadline,
        uint64 expectedNonce, uint24 fee, PositionChange[] calldata changes) external nonReentrant returns (bytes memory result) {
        _authorizedOperator();
        if (msg.sender != operator || !launched || !hook.isOperating(poolId)
            || expectedEpoch != operatorEpoch || expectedTerms != termsHash()
            || expectedNonce != planNonce || block.timestamp > deadline || changes.length > 16) revert NotOperating();
        hook.updateFee(key, fee);
        if (changes.length > 0) result = manager.unlock(abi.encode(changes));
        _enforceOperatorPositionPolicy();
        emit PlanExecuted(planId, msg.sender, planNonce++);
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager) || !entered) revert Unauthorized();
        PositionChange[] memory changes = abi.decode(data, (PositionChange[]));
        for (uint256 i; i < changes.length; ++i) {
            PositionChange memory c = changes[i];
            bytes32 id = keccak256(abi.encode(c.lower, c.upper));
            uint128 old = positionLiquidity[id];
            if (c.lower < minimumTick || c.upper > maximumTick || c.lower >= c.upper
                || c.lower % key.tickSpacing != 0 || c.upper % key.tickSpacing != 0
                || c.liquidityDelta > int256(type(int128).max)
                || c.liquidityDelta < -int256(uint256(old))) revert BadConfiguration();
            int256 nextTotal = int256(uint256(totalLiquidity)) + c.liquidityDelta;
            if (nextTotal < 0 || uint256(nextTotal) > liquidityLimit) revert BadConfiguration();
            if (!seenPosition[id]) {
                if (positionIds.length >= 16 || c.liquidityDelta <= 0) revert BadConfiguration();
                seenPosition[id] = true;
                positionIds.push(id);
                positionLower[id] = c.lower;
                positionUpper[id] = c.upper;
            }
            totalLiquidity = uint128(uint256(nextTotal));
            positionLiquidity[id] = uint128(uint256(int256(uint256(old)) + c.liquidityDelta));
            if (positionLiquidity[id] == 0) {
                // The limit applies to active positions, not the lifetime number of ranges.
                // Otherwise ordinary rebalancing eventually consumes every available slot.
                seenPosition[id] = false;
                for (uint256 j; j < positionIds.length; ++j) {
                    if (positionIds[j] == id) {
                        positionIds[j] = positionIds[positionIds.length - 1];
                        positionIds.pop();
                        break;
                    }
                }
            }
            (BalanceDelta delta, BalanceDelta fees) = manager.modifyLiquidity(key, ModifyLiquidityParams(c.lower, c.upper, c.liquidityDelta, bytes32(0)), "");
            if (fees.amount0() > 0) collectedFees0 += uint256(uint128(fees.amount0()));
            if (fees.amount1() > 0) collectedFees1 += uint256(uint128(fees.amount1()));
            if (fees.amount0() != 0 || fees.amount1() != 0) emit FeesCollected(id, fees.amount0(), fees.amount1());
            _checkDelta(delta.amount0(), c.maxSpend0, c.minReceive0);
            _checkDelta(delta.amount1(), c.maxSpend1, c.minReceive1);
            _settle(key.currency0, delta.amount0());
            _settle(key.currency1, delta.amount1());
            emit PositionChanged(id, c.lower, c.upper, c.liquidityDelta, delta.amount0(), delta.amount1());
        }
        return abi.encode(totalLiquidity);
    }

    function withdraw(address token, uint256 amount, address recipient) external onlyIssuer nonReentrant {
        if (recipient == address(0)) revert BadConfiguration();
        TokenOps.transfer(token, recipient, amount);
        emit Withdrawn(token, recipient, amount);
    }

    function positionCount() external view returns (uint256) { return positionIds.length; }

    function getPositions() public view returns (PositionView[] memory result) {
        result = new PositionView[](positionIds.length);
        for (uint256 i; i < result.length; ++i) {
            bytes32 id = positionIds[i];
            result[i] = PositionView(id, positionLower[id], positionUpper[id], positionLiquidity[id]);
        }
    }

    function closeAllPositions(uint256 minReceive0, uint256 minReceive1) external onlyIssuer nonReentrant {
        uint256 before0 = IERC20Minimal(Currency.unwrap(key.currency0)).balanceOf(address(this));
        uint256 before1 = IERC20Minimal(Currency.unwrap(key.currency1)).balanceOf(address(this));
        PositionChange[] memory changes = new PositionChange[](positionIds.length);
        for (uint256 i; i < changes.length; ++i) {
            bytes32 id = positionIds[i];
            changes[i] = PositionChange(positionLower[id], positionUpper[id], -int256(uint256(positionLiquidity[id])), 0, 0, 0, 0);
        }
        if (changes.length > 0) manager.unlock(abi.encode(changes));
        if (IERC20Minimal(Currency.unwrap(key.currency0)).balanceOf(address(this)) < before0 + minReceive0
            || IERC20Minimal(Currency.unwrap(key.currency1)).balanceOf(address(this)) < before1 + minReceive1) revert Slippage();
    }

    function termsHash() public view returns (bytes32) {
        return _termsHashFor(serviceAgreementId);
    }

    function _termsHashFor(uint256 agreementId) internal view virtual returns (bytes32) {
        bytes32 serviceTerms = address(serviceEscrow) == address(0) ? bytes32(0) : serviceEscrow.termsHash(agreementId);
        return keccak256(abi.encode(hook.termsHash(poolId), address(this), minimumTick, maximumTick, liquidityLimit, minimumFunding0, minimumFunding1, serviceTerms));
    }

    function _afterOperatorChange(address previous) internal virtual {}

    function _enforceOperatorPositionPolicy() internal view virtual {}

    function _authorizedOperator() private view {
        if (msg.sender != issuer && (msg.sender != operator || !registry.approved(msg.sender) || operatorTermsHash != termsHash()
            || !serviceEscrow.covers(serviceAgreementId, poolId, msg.sender))) revert Unauthorized();
    }

    function _checkDelta(int128 amount, uint256 maxSpend, uint256 minReceive) private pure {
        if (amount < 0 && uint256(-int256(amount)) > maxSpend) revert Slippage();
        if (minReceive > 0 && (amount < 0 || uint256(uint128(amount)) < minReceive)) revert Slippage();
    }

    function _settle(Currency currency, int128 amount) private {
        if (amount < 0) {
            manager.sync(currency);
            TokenOps.transfer(Currency.unwrap(currency), address(manager), uint256(-int256(amount)));
            manager.settle();
        } else if (amount > 0) manager.take(currency, address(this), uint256(uint128(amount)));
    }
}
