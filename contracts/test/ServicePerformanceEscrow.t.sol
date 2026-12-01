// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {BindingMandateFixture} from "./BindingMandate.t.sol";
import {BandedIssuerVault} from "../src/BandedIssuerVault.sol";
import {ServicePerformanceEscrow} from "../src/ServicePerformanceEscrow.sol";

contract ServicePerformanceEscrowTest is BindingMandateFixture {
    address private constant VERIFIER = address(0x7001);
    uint128 private constant BONUS = 50e6;
    uint256 private constant PERFORMANCE_FUND = 500e6;
    bytes32 private constant CRITERIA = keccak256("Holder order size, floor, checkpoints and issuer exceptions v1");
    bytes32 private constant MET_EVIDENCE = keccak256("Fixture: registered holder debit and quote credit");
    bytes32 private constant MISS_EVIDENCE = keccak256("Fixture: price limit or liquidity prevents registered fill");
    bytes32 private constant PAUSE_EVIDENCE = keccak256("Fixture: issuer paused the pool within this window");
    bytes32 private constant UNKNOWN_EVIDENCE = keccak256("Fixture: expected order result is missing");

    ServicePerformanceEscrow private pilot;

    function setUp() public override {
        super.setUp();
        _market(true, false);
        pilot = new ServicePerformanceEscrow(BandedIssuerVault(address(vault)));
        quote.mint(ISSUER, PERFORMANCE_FUND);
        vm.startPrank(ISSUER);
        quote.approve(address(pilot), PERFORMANCE_FUND);
        pilot.fund(PERFORMANCE_FUND);
        vm.stopPrank();
    }

    function testTwoAttestationsPayOnlyMetAndRefundUnresolvedWindows() public {
        ServicePerformanceEscrow.OfferTerms memory agreed = _terms(PRIMARY, address(0), 5);
        uint256 offer = _createAndAccept(agreed);
        assertEq(pilot.reserved(), 5 * BONUS);
        vm.expectRevert(ServicePerformanceEscrow.InvalidTerms.selector);
        vm.prank(ISSUER);
        pilot.createOffer(agreed);
        vm.expectRevert(ServicePerformanceEscrow.InvalidWindow.selector);
        _attest(PRIMARY, offer, 0, ServicePerformanceEscrow.Outcome.Met, MET_EVIDENCE);

        vm.warp(agreed.firstWindow);
        (uint256 debit, uint256 credit,) = _sell(35e6, 34e6, 210);
        assertEq(debit, 35e6);
        bytes32 receipt = keccak256(abi.encode(id, HOLDER, block.timestamp, debit, credit));
        vm.warp(agreed.firstWindow + 60);
        vm.expectRevert(ServicePerformanceEscrow.Unauthorized.selector);
        _attest(VERIFIER, offer, 0, ServicePerformanceEscrow.Outcome.Met, receipt);
        _attest(PRIMARY, offer, 0, ServicePerformanceEscrow.Outcome.Met, receipt);
        _attest(ISSUER, offer, 0, ServicePerformanceEscrow.Outcome.Met, MET_EVIDENCE);
        _assertResult(offer, 0, ServicePerformanceEscrow.Outcome.Unreported, 0);
        _attest(ISSUER, offer, 0, ServicePerformanceEscrow.Outcome.Met, receipt);
        _assertResult(offer, 0, ServicePerformanceEscrow.Outcome.Met, receipt);
        vm.expectRevert(ServicePerformanceEscrow.InvalidWindow.selector);
        _attest(PRIMARY, offer, 0, ServicePerformanceEscrow.Outcome.Met, receipt);

        vm.warp(agreed.firstWindow + 120);
        _attestBoth(offer, 1, ServicePerformanceEscrow.Outcome.Missed, MISS_EVIDENCE);
        vm.prank(ISSUER);
        hook.setPaused(id, true);
        vm.warp(agreed.firstWindow + 180);
        _attestBoth(offer, 2, ServicePerformanceEscrow.Outcome.Excused, PAUSE_EVIDENCE);
        vm.prank(ISSUER);
        hook.setPaused(id, false);
        vm.warp(agreed.firstWindow + 240);
        _attestBoth(offer, 3, ServicePerformanceEscrow.Outcome.Unknown, UNKNOWN_EVIDENCE);
        _assertResult(offer, 1, ServicePerformanceEscrow.Outcome.Missed, MISS_EVIDENCE);
        _assertResult(offer, 2, ServicePerformanceEscrow.Outcome.Excused, PAUSE_EVIDENCE);
        _assertResult(offer, 3, ServicePerformanceEscrow.Outcome.Unknown, UNKNOWN_EVIDENCE);
        assertEq(pilot.reserved(), 2 * BONUS);

        vm.warp(agreed.reportingDeadline + 1);
        pilot.closeReporting(offer);
        _assertResult(offer, 4, ServicePerformanceEscrow.Outcome.Unknown, 0);
        assertEq(pilot.reserved(), BONUS);
        vm.expectRevert(ServicePerformanceEscrow.InsufficientFunding.selector);
        vm.prank(ISSUER);
        pilot.refundUnreserved(PERFORMANCE_FUND - BONUS + 1);
        vm.prank(ISSUER);
        pilot.refundUnreserved(PERFORMANCE_FUND - BONUS);
        uint256 before = quote.balanceOf(PRIMARY);
        vm.prank(PRIMARY);
        assertEq(pilot.claim(offer), BONUS);
        assertEq(quote.balanceOf(PRIMARY) - before, BONUS);
        vm.prank(PRIMARY);
        assertEq(pilot.claim(offer), 0);
        assertEq(pilot.reserved(), 0);
        assertEq(quote.balanceOf(address(pilot)), 0);
        assertEq(quote.balanceOf(address(service)), 3000e6);
        assertGt(service.earned(0), 0);
    }

    function testVerifierAttributesOnlyFullWindowToHistoricProviderAtHandover() public {
        ServicePerformanceEscrow.OfferTerms memory firstTerms = _terms(PRIMARY, VERIFIER, 2);
        uint256 firstOffer = _createAndAccept(firstTerms);
        vm.warp(firstTerms.firstWindow + 90);
        vm.prank(ISSUER);
        vault.activateFallback();
        vm.warp(firstTerms.firstWindow + 120);

        vm.expectRevert(ServicePerformanceEscrow.Unauthorized.selector);
        _attest(ISSUER, firstOffer, 0, ServicePerformanceEscrow.Outcome.Met, MET_EVIDENCE);
        _attest(VERIFIER, firstOffer, 0, ServicePerformanceEscrow.Outcome.Met, MET_EVIDENCE);
        vm.expectRevert(ServicePerformanceEscrow.InvalidWindow.selector);
        _attest(VERIFIER, firstOffer, 1, ServicePerformanceEscrow.Outcome.Met, MET_EVIDENCE);
        _attest(VERIFIER, firstOffer, 1, ServicePerformanceEscrow.Outcome.Excused, keccak256("Fixture: handover during window"));
        ServicePerformanceEscrow.OfferTerms memory nextTerms = _terms(STANDBY, VERIFIER, 1);
        uint256 nextOffer = _createAndAccept(nextTerms);
        vm.warp(nextTerms.firstWindow + 60);
        _attest(VERIFIER, nextOffer, 0, ServicePerformanceEscrow.Outcome.Met, MET_EVIDENCE);

        vm.expectRevert(ServicePerformanceEscrow.Unauthorized.selector);
        vm.prank(STANDBY);
        pilot.claim(firstOffer);
        vm.startPrank(PRIMARY);
        assertEq(pilot.claim(firstOffer), BONUS);
        uint256 basePay = service.claim(0);
        vm.stopPrank();
        assertGt(basePay, 0);
        vm.prank(STANDBY);
        assertEq(pilot.claim(nextOffer), BONUS);
        assertEq(pilot.reserved(), 0);
        assertEq(vault.operator(), STANDBY);
    }

    function testApprovalCannotFollowChangedOrWithdrawnTerms() public {
        ServicePerformanceEscrow.OfferTerms memory agreed = _terms(PRIMARY, VERIFIER, 2);
        vm.prank(ISSUER);
        uint256 offer = pilot.createOffer(agreed);
        bytes32 offerHash = pilot.termsHash(offer);
        vm.expectRevert(ServicePerformanceEscrow.InvalidTerms.selector);
        vm.prank(PRIMARY);
        pilot.acceptOffer(offer, bytes32(uint256(1)));
        vm.prank(ISSUER);
        hook.setBudget(id, BUDGET + 1);
        vm.expectRevert(ServicePerformanceEscrow.InvalidTerms.selector);
        vm.prank(PRIMARY);
        pilot.acceptOffer(offer, offerHash);
        vm.prank(ISSUER);
        pilot.withdrawUnacceptedOffer(offer);
        assertEq(pilot.reserved(), 0);
    }

    function testUnderlyingCancellationEndsWindowEvenWhenOperatorRemainsListed() public {
        ServicePerformanceEscrow.OfferTerms memory agreed = _terms(PRIMARY, VERIFIER, 1);
        uint256 offer = _createAndAccept(agreed);
        vm.warp(agreed.firstWindow + 30);
        vm.prank(ISSUER);
        service.cancelAgreement(0);
        assertEq(vault.operator(), PRIMARY);
        vm.warp(agreed.firstWindow + 60);
        vm.expectRevert(ServicePerformanceEscrow.InvalidWindow.selector);
        _attest(VERIFIER, offer, 0, ServicePerformanceEscrow.Outcome.Met, MET_EVIDENCE);
        _attest(VERIFIER, offer, 0, ServicePerformanceEscrow.Outcome.Excused, keccak256("Fixture: issuer cancelled service"));
        assertEq(pilot.reserved(), 0);
    }

    function _terms(address provider, address verifier, uint16 count) private view returns (ServicePerformanceEscrow.OfferTerms memory) {
        return ServicePerformanceEscrow.OfferTerms(vault.operatorEpoch(), provider, vault.operatorTermsHash(), CRITERIA, verifier,
            uint64(block.timestamp + 10), 60, count, uint64(block.timestamp + 10 + uint256(count) * 60 + 30), BONUS);
    }

    function _createAndAccept(ServicePerformanceEscrow.OfferTerms memory agreed) private returns (uint256 offer) {
        vm.prank(ISSUER);
        offer = pilot.createOffer(agreed);
        bytes32 digest = pilot.termsHash(offer);
        vm.prank(agreed.provider);
        pilot.acceptOffer(offer, digest);
    }

    function _attest(address signer, uint256 offer, uint16 index, ServicePerformanceEscrow.Outcome outcome, bytes32 evidence) private {
        vm.prank(signer);
        pilot.attest(offer, index, outcome, evidence);
    }

    function _attestBoth(uint256 offer, uint16 index, ServicePerformanceEscrow.Outcome outcome, bytes32 evidence) private {
        _attest(PRIMARY, offer, index, outcome, evidence);
        _attest(ISSUER, offer, index, outcome, evidence);
    }

    function _assertResult(uint256 offer, uint16 index, ServicePerformanceEscrow.Outcome outcome, bytes32 evidence) private view {
        (ServicePerformanceEscrow.Outcome actual, bytes32 hash) = pilot.windowResult(offer, index);
        assertEq(uint256(actual), uint256(outcome));
        assertEq(hash, evidence);
    }
}
