// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BandedIssuerVault} from "./BandedIssuerVault.sol";
import {TokenOps, IERC20Minimal} from "./TokenOps.sol";

/// @notice Prepaid pilot bonuses for evidenced service in fixed, non-overlapping
/// windows. Window outcomes depend on agreed attestors. The operator span limits
/// attribution, while evidence determines whether the service criteria were met.
contract ServicePerformanceEscrow {
    enum Outcome { Unreported, Met, Missed, Excused, Unknown }

    struct OfferTerms {
        uint64 epoch;
        address provider;
        bytes32 mandateTerms;
        bytes32 evidenceCriteria;
        address verifier;
        uint64 firstWindow;
        uint64 windowDuration;
        uint16 windowCount;
        uint64 reportingDeadline;
        uint128 bonusPerWindow;
    }

    struct Offer {
        bool accepted;
        bool closed;
        uint16 reported;
        uint256 earned;
        uint256 paid;
    }

    struct Window {
        bytes32 issuerAttestation;
        bytes32 providerAttestation;
        bytes32 evidence;
        Outcome outcome;
    }

    BandedIssuerVault public immutable market;
    address public immutable issuer;
    address public immutable token;
    uint256 public reserved;
    uint256 public nextOfferId;
    mapping(uint256 => OfferTerms) public terms;
    mapping(uint256 => Offer) public offers;
    mapping(uint64 => uint256) private epochOffer;
    mapping(uint256 => mapping(uint16 => Window)) private windows;
    bool private entered;

    error Unauthorized();
    error InvalidTerms();
    error InvalidWindow();
    error InsufficientFunding();
    error Reentered();

    event Funded(uint256 amount);
    event Offered(uint256 indexed id, uint64 indexed epoch, address indexed provider, bytes32 termsHash);
    event Accepted(uint256 indexed id, bytes32 termsHash);
    event WithdrawnOffer(uint256 indexed id, uint256 released);
    event Attested(uint256 indexed id, uint16 indexed window, address indexed attestor, Outcome outcome, bytes32 evidence);
    event WindowResolved(uint256 indexed id, uint16 indexed window, Outcome outcome, bytes32 evidence, uint256 bonus);
    event ReportingClosed(uint256 indexed id, uint16 unknownCount, uint256 released);
    event Claimed(uint256 indexed id, address indexed provider, uint256 amount);
    event Refunded(uint256 amount);

    constructor(BandedIssuerVault market_) {
        market = market_;
        issuer = market_.issuer();
        token = Currency.unwrap(market_.hook().quote());
    }

    modifier onlyIssuer() { if (msg.sender != issuer) revert Unauthorized(); _; }
    modifier nonReentrant() { if (entered) revert Reentered(); entered = true; _; entered = false; }

    function fund(uint256 amount) external onlyIssuer nonReentrant {
        uint256 beforeBalance = IERC20Minimal(token).balanceOf(address(this));
        TokenOps.transferFrom(token, issuer, address(this), amount);
        if (IERC20Minimal(token).balanceOf(address(this)) != beforeBalance + amount) revert InvalidTerms();
        emit Funded(amount);
    }

    function createOffer(OfferTerms calldata proposed) external onlyIssuer nonReentrant returns (uint256 id) {
        (address provider, bytes32 acceptedTerms, uint64 activeFrom, uint64 activeUntil) = market.operatorSpan(proposed.epoch);
        uint256 finalWindowEnd = uint256(proposed.firstWindow) + uint256(proposed.windowDuration) * proposed.windowCount;
        if (proposed.epoch != market.operatorEpoch() || provider == address(0) || provider == issuer
            || !market.registry().approved(provider)
            || proposed.provider != provider || proposed.mandateTerms != acceptedTerms || market.termsHash() != acceptedTerms
            || proposed.evidenceCriteria == bytes32(0) || proposed.verifier == issuer || proposed.verifier == provider
            || proposed.firstWindow < block.timestamp || proposed.firstWindow < activeFrom || finalWindowEnd > activeUntil
            || proposed.windowDuration == 0 || proposed.windowCount == 0 || proposed.reportingDeadline <= finalWindowEnd
            || proposed.bonusPerWindow == 0 || epochOffer[proposed.epoch] != 0) revert InvalidTerms();

        uint256 total = uint256(proposed.bonusPerWindow) * proposed.windowCount;
        if (IERC20Minimal(token).balanceOf(address(this)) < reserved + total) revert InsufficientFunding();
        reserved += total;
        id = nextOfferId++;
        epochOffer[proposed.epoch] = id + 1;
        terms[id] = proposed;
        emit Offered(id, proposed.epoch, provider, termsHash(id));
    }

    function termsHash(uint256 id) public view returns (bytes32) {
        OfferTerms memory offer = terms[id];
        if (offer.provider == address(0)) revert InvalidTerms();
        return keccak256(abi.encode(block.chainid, address(this), address(market), id, offer));
    }

    function acceptOffer(uint256 id, bytes32 expectedTerms) external nonReentrant {
        OfferTerms storage agreed = terms[id];
        Offer storage offer = offers[id];
        if (msg.sender != agreed.provider) revert Unauthorized();
        if (offer.accepted || offer.closed || block.timestamp > agreed.firstWindow || termsHash(id) != expectedTerms
            || !market.registry().approved(agreed.provider)
            || market.operatorEpoch() != agreed.epoch || market.termsHash() != agreed.mandateTerms) revert InvalidTerms();
        (,,, uint64 activeUntil) = market.operatorSpan(agreed.epoch);
        if (_windowEnd(agreed, agreed.windowCount - 1) > activeUntil) revert InvalidTerms();
        offer.accepted = true;
        emit Accepted(id, expectedTerms);
    }

    function withdrawUnacceptedOffer(uint256 id) external nonReentrant {
        OfferTerms storage agreed = terms[id];
        Offer storage offer = offers[id];
        if (msg.sender != issuer && block.timestamp <= agreed.firstWindow) revert Unauthorized();
        if (agreed.provider == address(0) || offer.accepted || offer.closed) revert InvalidTerms();
        offer.closed = true;
        delete epochOffer[agreed.epoch];
        uint256 released = uint256(agreed.bonusPerWindow) * agreed.windowCount;
        reserved -= released;
        emit WithdrawnOffer(id, released);
    }

    function attest(uint256 id, uint16 windowIndex, Outcome outcome, bytes32 evidence) external nonReentrant {
        OfferTerms storage agreed = terms[id];
        Offer storage offer = offers[id];
        Window storage window = windows[id][windowIndex];
        uint256 end = _windowEnd(agreed, windowIndex);
        if (!offer.accepted || offer.closed || windowIndex >= agreed.windowCount || outcome == Outcome.Unreported
            || evidence == bytes32(0) || window.outcome != Outcome.Unreported || block.timestamp < end
            || block.timestamp > agreed.reportingDeadline) revert InvalidWindow();
        if (outcome == Outcome.Met) {
            (address provider, bytes32 acceptedTerms, uint64 activeFrom, uint64 activeUntil) = market.operatorSpan(agreed.epoch);
            if (provider != agreed.provider || acceptedTerms != agreed.mandateTerms
                || end - agreed.windowDuration < activeFrom || end > activeUntil) revert InvalidWindow();
        }

        if (agreed.verifier == address(0)) {
            bytes32 attestation = keccak256(abi.encode(outcome, evidence));
            if (msg.sender == issuer) window.issuerAttestation = attestation;
            else if (msg.sender == agreed.provider) window.providerAttestation = attestation;
            else revert Unauthorized();
            emit Attested(id, windowIndex, msg.sender, outcome, evidence);
            if (window.issuerAttestation != window.providerAttestation) return;
        } else {
            if (msg.sender != agreed.verifier) revert Unauthorized();
            emit Attested(id, windowIndex, msg.sender, outcome, evidence);
        }

        window.outcome = outcome;
        window.evidence = evidence;
        ++offer.reported;
        if (outcome == Outcome.Met) offer.earned += agreed.bonusPerWindow;
        else reserved -= agreed.bonusPerWindow;
        emit WindowResolved(id, windowIndex, outcome, evidence, outcome == Outcome.Met ? agreed.bonusPerWindow : 0);
    }

    function windowResult(uint256 id, uint16 windowIndex) external view returns (Outcome outcome, bytes32 evidence) {
        if (windowIndex >= terms[id].windowCount) revert InvalidWindow();
        Window storage window = windows[id][windowIndex];
        outcome = window.outcome;
        if (outcome == Outcome.Unreported && offers[id].accepted && offers[id].closed) outcome = Outcome.Unknown;
        evidence = window.evidence;
    }

    function closeReporting(uint256 id) external nonReentrant {
        OfferTerms storage agreed = terms[id];
        Offer storage offer = offers[id];
        if (!offer.accepted || offer.closed || block.timestamp <= agreed.reportingDeadline) revert InvalidTerms();
        offer.closed = true;
        uint16 unknown = agreed.windowCount - offer.reported;
        uint256 released = uint256(agreed.bonusPerWindow) * unknown;
        reserved -= released;
        emit ReportingClosed(id, unknown, released);
    }

    function claim(uint256 id) external nonReentrant returns (uint256 amount) {
        address provider = terms[id].provider;
        if (msg.sender != provider) revert Unauthorized();
        Offer storage offer = offers[id];
        amount = offer.earned - offer.paid;
        offer.paid = offer.earned;
        reserved -= amount;
        if (amount > 0) TokenOps.transfer(token, provider, amount);
        emit Claimed(id, provider, amount);
    }

    function refundUnreserved(uint256 amount) external onlyIssuer nonReentrant {
        if (IERC20Minimal(token).balanceOf(address(this)) < reserved + amount) revert InsufficientFunding();
        TokenOps.transfer(token, issuer, amount);
        emit Refunded(amount);
    }

    function _windowEnd(OfferTerms storage agreed, uint16 windowIndex) private view returns (uint256) {
        return uint256(agreed.firstWindow) + uint256(agreed.windowDuration) * (uint256(windowIndex) + 1);
    }
}
