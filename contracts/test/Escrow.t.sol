// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {Base} from "./Base.t.sol";
import {ILongevityTreasury as T} from "../src/interfaces/ILongevityTreasury.sol";
import {IServiceEscrow as E} from "../src/interfaces/IServiceEscrow.sol";

contract EscrowTest is Base {
    address alice = member(1);
    uint256 offerId;
    uint256 commitmentId;
    bytes32 id;
    uint256 constant FEE = 0.00081 ether;

    function setUp() public override {
        super.setUp();
        offerId = newOffer(5, 20);
        commitmentId = commitMany(offerId, 5);
        vm.prank(lab);
        treasury.closeOffer(offerId);
        vm.deal(alice, 1 ether);
    }

    // helpers: move a fresh agreement to a given state

    function openIt() internal {
        E.Terms memory t = makeTerms(alice, commitmentId, T5);
        id = t.agreementId;
        bytes memory sig = sign(t);
        vm.prank(alice);
        escrow.open(t, sig);
    }

    function startIt() internal {
        openIt();
        vm.prank(lab);
        escrow.start(id);
    }

    function deliverIt() internal {
        startIt();
        vm.prank(lab);
        escrow.submitEvidence(id, keccak256("salted evidence"));
    }

    function disputeIt() internal returns (uint256) {
        deliverIt();
        vm.prank(alice);
        escrow.dispute{value: FEE}(id, "{}");
        return escrow.getAgreement(id).disputeId;
    }

    function assertStatus(E.Status s) internal view {
        assertEq(uint8(escrow.getAgreement(id).status), uint8(s));
    }

    function expectStatusError(E.Status s) internal {
        vm.expectRevert(abi.encodeWithSelector(E.WrongStatus.selector, s));
    }

    /// Alice started with 1.50 and always gets 0.20 back at opening.
    function assertPayout(uint256 toMember, uint256 toLab, uint256 toPlatform) internal view {
        assertEq(treasury.available(alice), T1 - T5 + toMember);
        assertEq(treasury.reserved(alice), 0);
        assertEq(usdc.balanceOf(lab), toLab);
        assertEq(usdc.balanceOf(platform), toPlatform);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    // open

    function test_open() public {
        openIt();
        assertStatus(E.Status.Funded);
        assertEq(usdc.balanceOf(address(escrow)), T5);
        assertEq(treasury.available(alice), 0.2e6);
        assertEq(uint8(treasury.getCommitment(commitmentId).status), uint8(T.CommitmentStatus.Consumed));
    }

    function test_open_belowGroupPrice() public {
        E.Terms memory t = makeTerms(alice, commitmentId, 1e6);
        bytes memory sig = sign(t);
        vm.prank(alice);
        escrow.open(t, sig);
        assertEq(treasury.available(alice), 0.5e6);
    }

    function openFails(E.Terms memory t, bytes4 err) internal {
        bytes memory sig = sign(t);
        vm.prank(alice);
        vm.expectRevert(err);
        escrow.open(t, sig);
    }

    function test_open_badTerms() public {
        E.Terms memory t = makeTerms(alice, commitmentId, T5);
        t.agreementId = 0;
        openFails(t, E.InvalidTerms.selector);
        t = makeTerms(alice, commitmentId, T5);
        t.feeBps = 0;
        openFails(t, E.InvalidTerms.selector);
        t = makeTerms(alice, commitmentId, T5);
        t.reviewWindow = 1 hours - 1;
        openFails(t, E.InvalidTerms.selector);
        t = makeTerms(alice, commitmentId, T5);
        t.reviewWindow = 30 days + 1;
        openFails(t, E.InvalidTerms.selector);
        t = makeTerms(alice, commitmentId, T5);
        t.cancelBy = t.deliverBy + 1;
        openFails(t, E.InvalidTerms.selector);
        t = makeTerms(alice, commitmentId, T5);
        t.deliverBy = uint64(block.timestamp);
        openFails(t, E.InvalidTerms.selector);
        t = makeTerms(alice, commitmentId, T5);
        t.quoteExpiry = uint64(block.timestamp - 1);
        openFails(t, E.QuoteExpired.selector);
    }

    function test_open_commitmentChecks() public {
        openFails(makeTerms(alice, commitmentId, T5 + 1), T.PriceAboveGroupPrice.selector);
        openFails(makeTerms(alice, commitmentId, 0), T.ZeroAmount.selector);
        openFails(makeTerms(alice, commitmentId + 1, T5), T.WrongMember.selector); // someone else's commitment
        openFails(makeTerms(alice, 99, T5), T.WrongMember.selector);

        // Offer still open
        uint256 other = newOffer(1, 5);
        fund(alice, T1);
        vm.prank(alice);
        uint256 c2 = treasury.commit(other);
        openFails(makeTerms(alice, c2, T5), T.OfferNotActive.selector);

        // Another lab signs for this lab's offer
        (address lab2, uint256 key2) = makeAddrAndKey("lab2");
        E.Terms memory t = makeTerms(alice, commitmentId, T5);
        t.provider = lab2;
        bytes memory sig = signWith(key2, t);
        vm.prank(alice);
        vm.expectRevert(T.WrongProvider.selector);
        escrow.open(t, sig);

        skip(2 days + 1);
        openFails(makeTerms(alice, commitmentId, T5), T.BookingDeadlinePassed.selector);
    }

    function test_open_signature() public {
        E.Terms memory t = makeTerms(alice, commitmentId, T5);
        bytes memory sig = sign(t);
        vm.prank(stranger);
        vm.expectRevert(E.OnlyMember.selector);
        escrow.open(t, sig);

        t.price = 1; // changed after signing
        vm.prank(alice);
        vm.expectRevert(E.BadProviderSignature.selector);
        escrow.open(t, sig);

        (, uint256 wrongKey) = makeAddrAndKey("forger");
        t = makeTerms(alice, commitmentId, T5);
        sig = signWith(wrongKey, t);
        vm.prank(alice);
        vm.expectRevert(E.BadProviderSignature.selector);
        escrow.open(t, sig);
    }

    function test_open_noReuse() public {
        openIt();
        E.Terms memory t = makeTerms(alice, commitmentId, T5);
        openFails(t, E.AgreementExists.selector);
        t.agreementId = keccak256("new id, same commitment");
        openFails(t, T.CommitmentNotReserved.selector);
    }

    // normal path

    function test_accept() public {
        deliverIt();
        vm.prank(alice);
        escrow.accept(id);
        assertStatus(E.Status.Settled);
        assertPayout(0, 1.235e6, 0.065e6);
    }

    function test_finalizeOnlyAfterReviewWindow() public {
        deliverIt();
        skip(1 hours);
        vm.expectRevert(E.TooEarly.selector);
        escrow.finalize(id);
        skip(1);
        vm.prank(stranger);
        escrow.finalize(id);
        assertStatus(E.Status.Settled);
        assertPayout(0, 1.235e6, 0.065e6);
    }

    // cancel and expiry

    function test_memberCancel() public {
        openIt();
        skip(1 hours); // exactly cancelBy
        vm.prank(alice);
        escrow.cancel(id);
        assertStatus(E.Status.Refunded);
        assertPayout(T5, 0, 0);
    }

    function test_memberCancelTooLate() public {
        openIt();
        skip(1 hours + 1);
        vm.prank(alice);
        vm.expectRevert(E.DeadlinePassed.selector);
        escrow.cancel(id);
    }

    function test_memberCannotCancelStartedWork() public {
        startIt();
        vm.prank(alice);
        expectStatusError(E.Status.InProgress);
        escrow.cancel(id);
    }

    function test_labCancel_funded() public {
        openIt();
        labCancels();
    }

    function test_labCancel_inProgress() public {
        startIt();
        labCancels();
    }

    function test_labCancel_afterEvidence() public {
        deliverIt();
        labCancels();
    }

    function labCancels() internal {
        vm.prank(lab);
        escrow.cancel(id);
        assertStatus(E.Status.Refunded);
        assertPayout(T5, 0, 0);
    }

    function test_refundExpired_funded() public {
        openIt();
        expires();
    }

    function test_refundExpired_inProgress() public {
        startIt();
        expires();
    }

    function expires() internal {
        skip(1 days);
        vm.expectRevert(E.TooEarly.selector);
        escrow.refundExpired(id);
        skip(1);
        vm.prank(stranger);
        escrow.refundExpired(id);
        assertStatus(E.Status.Refunded);
        assertPayout(T5, 0, 0);
    }

    function test_noExpiryRefundOnceDelivered() public {
        deliverIt();
        skip(1 days + 1);
        expectStatusError(E.Status.EvidenceSubmitted);
        escrow.refundExpired(id);
    }

    function test_labCannotStartOrDeliverLate() public {
        openIt();
        uint256 snap = vm.snapshotState();
        skip(1 days + 1);
        vm.startPrank(lab);
        vm.expectRevert(E.DeadlinePassed.selector);
        escrow.start(id);
        vm.revertToState(snap);
        escrow.start(id);
        skip(1 days + 1);
        vm.expectRevert(E.DeadlinePassed.selector);
        escrow.submitEvidence(id, bytes32(uint256(1)));
    }

    // disputes

    function test_disputeRules() public {
        deliverIt();
        vm.prank(lab);
        vm.expectRevert(E.OnlyMember.selector);
        escrow.dispute(id, "{}");

        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(E.WrongArbitrationFee.selector, FEE));
        escrow.dispute{value: FEE - 1}(id, "{}");
        vm.expectRevert(abi.encodeWithSelector(E.WrongArbitrationFee.selector, FEE));
        escrow.dispute{value: FEE + 1}(id, "{}");
        skip(1 hours + 1);
        vm.expectRevert(E.DeadlinePassed.selector);
        escrow.dispute{value: FEE}(id, "{}");
    }

    function test_disputeFreezesAgreement() public {
        uint256 d = disputeIt();
        assertStatus(E.Status.Disputed);
        assertEq(escrow.agreementOfDispute(d), id);
        assertEq(address(kleros).balance, FEE);
        skip(10 days);
        expectStatusError(E.Status.Disputed);
        escrow.finalize(id);
        expectStatusError(E.Status.Disputed);
        escrow.refundExpired(id);
        vm.prank(lab);
        expectStatusError(E.Status.Disputed);
        escrow.cancel(id);
        vm.prank(alice);
        expectStatusError(E.Status.Disputed);
        escrow.accept(id);
    }

    /// The live Kleros testnet site finds the question and the evidence through the older event.
    function test_disputeLinksTemplateForKlerosIndexer() public {
        deliverIt();
        vm.recordLogs();
        vm.prank(alice);
        escrow.dispute{value: FEE}(id, "{}");
        uint256 d = escrow.getAgreement(id).disputeId;

        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] != keccak256("DisputeRequest(address,uint256,uint256,uint256,string)")) continue;
            found++;
            assertEq(logs[i].emitter, address(escrow));
            assertEq(logs[i].topics[1], bytes32(uint256(uint160(address(kleros)))));
            assertEq(logs[i].topics[2], bytes32(d));
            (uint256 externalId, uint256 template,) = abi.decode(logs[i].data, (uint256, uint256, string));
            assertEq(externalId, d); // must equal the id passed to submitEvidence, or the site shows no evidence
            assertEq(template, escrow.templateId());
        }
        assertEq(found, 1);
    }

    function test_ruling_refund() public {
        kleros.giveRuling(disputeIt(), 1);
        assertStatus(E.Status.Refunded);
        assertPayout(T5, 0, 0);
    }

    function test_ruling_payLab() public {
        kleros.giveRuling(disputeIt(), 2);
        assertStatus(E.Status.Settled);
        assertPayout(0, 1.235e6, 0.065e6);
    }

    function test_ruling_split() public {
        kleros.giveRuling(disputeIt(), 3);
        assertStatus(E.Status.SplitSettlement);
        assertPayout(0.65e6, 0.6175e6, 0.0325e6);
    }

    function test_ruling_refusedSplits() public {
        kleros.giveRuling(disputeIt(), 0);
        assertStatus(E.Status.SplitSettlement);
        assertPayout(0.65e6, 0.6175e6, 0.0325e6);
    }

    function test_ruling_access() public {
        uint256 d = disputeIt();
        vm.prank(alice);
        vm.expectRevert(E.OnlyArbitrator.selector);
        escrow.rule(d, 1);
        vm.expectRevert(E.InvalidRuling.selector);
        kleros.giveRuling(d, 4);
        vm.prank(address(kleros));
        vm.expectRevert(E.UnknownDispute.selector);
        escrow.rule(d + 1, 1);
        kleros.giveRuling(d, 1);
        kleros.giveRuling(d, 2); // a second ruling moves nothing
        assertStatus(E.Status.Refunded);
        assertPayout(T5, 0, 0);
    }

    // agreed settlement

    function settle(address proposer, address accepter, uint256 toMember) internal {
        vm.prank(proposer);
        escrow.proposeSettlement(id, toMember);
        vm.prank(accepter);
        escrow.acceptSettlement(id, toMember);
    }

    function test_settle_partialRefundBeforeDispute() public {
        deliverIt();
        settle(lab, alice, 0.3e6);
        assertStatus(E.Status.SplitSettlement);
        assertPayout(0.3e6, 0.95e6, 0.05e6);
    }

    function test_settle_fullAmounts() public {
        startIt();
        uint256 snap = vm.snapshotState();
        settle(alice, lab, T5);
        assertStatus(E.Status.Refunded);
        assertPayout(T5, 0, 0);
        vm.revertToState(snap);
        settle(alice, lab, 0);
        assertStatus(E.Status.Settled);
        assertPayout(0, 1.235e6, 0.065e6);
    }

    function test_settle_duringDisputeMakesRulingHarmless() public {
        uint256 d = disputeIt();
        settle(alice, lab, 0.3e6);
        kleros.giveRuling(d, 1);
        assertStatus(E.Status.SplitSettlement);
        assertPayout(0.3e6, 0.95e6, 0.05e6);
    }

    function test_settle_needsTheOtherSidesExactProposal() public {
        deliverIt();
        vm.prank(alice);
        vm.expectRevert(E.InvalidSettlement.selector); // nothing proposed
        escrow.acceptSettlement(id, 0);

        vm.startPrank(lab);
        vm.expectRevert(E.InvalidSettlement.selector);
        escrow.proposeSettlement(id, T5 + 1);
        escrow.proposeSettlement(id, 0.3e6);
        vm.expectRevert(E.InvalidSettlement.selector); // own proposal
        escrow.acceptSettlement(id, 0.3e6);
        escrow.proposeSettlement(id, 0.2e6); // replaces the first
        vm.stopPrank();
        assertEq(escrow.getSettlementProposal(id).toMember, 0.2e6);
        assertEq(escrow.getSettlementProposal(id).by, lab);

        vm.prank(alice);
        vm.expectRevert(E.InvalidSettlement.selector);
        escrow.acceptSettlement(id, 0.3e6);

        vm.startPrank(stranger);
        vm.expectRevert(E.NotAllowed.selector);
        escrow.proposeSettlement(id, 0);
        vm.expectRevert(E.NotAllowed.selector);
        escrow.acceptSettlement(id, 0.2e6);
    }

    function test_settle_onlyWhileInProgress() public {
        openIt();
        vm.prank(alice);
        expectStatusError(E.Status.Funded);
        escrow.proposeSettlement(id, 0);
        vm.startPrank(lab);
        escrow.start(id);
        escrow.submitEvidence(id, 0);
        escrow.proposeSettlement(id, 0.3e6);
        vm.stopPrank();
        vm.startPrank(alice);
        escrow.accept(id);
        expectStatusError(E.Status.Settled);
        escrow.acceptSettlement(id, 0.3e6);
    }

    // wrong caller and wrong state, everywhere

    function test_wrongCallers() public {
        openIt();
        vm.startPrank(stranger);
        vm.expectRevert(E.OnlyProvider.selector);
        escrow.start(id);
        vm.expectRevert(E.OnlyProvider.selector);
        escrow.submitEvidence(id, 0);
        vm.expectRevert(E.OnlyMember.selector);
        escrow.accept(id);
        vm.expectRevert(E.OnlyMember.selector);
        escrow.dispute(id, "");
        vm.expectRevert(E.NotAllowed.selector);
        escrow.cancel(id);
    }

    function test_wrongStates() public {
        openIt();
        vm.prank(lab);
        expectStatusError(E.Status.Funded);
        escrow.submitEvidence(id, 0);
        vm.startPrank(alice);
        expectStatusError(E.Status.Funded);
        escrow.accept(id);
        expectStatusError(E.Status.Funded);
        escrow.dispute{value: FEE}(id, "");
        expectStatusError(E.Status.Funded);
        escrow.finalize(id);
        vm.stopPrank();

        vm.startPrank(lab);
        escrow.start(id);
        expectStatusError(E.Status.InProgress);
        escrow.start(id);
        escrow.submitEvidence(id, 0);
        vm.stopPrank();

        vm.prank(alice);
        escrow.accept(id);
        vm.prank(alice);
        expectStatusError(E.Status.Settled);
        escrow.accept(id);
        expectStatusError(E.Status.Settled);
        escrow.finalize(id);
        vm.prank(lab);
        expectStatusError(E.Status.Settled);
        escrow.cancel(id);
    }

    function test_unknownAgreement() public {
        expectStatusError(E.Status.None);
        escrow.finalize(bytes32(uint256(7)));
        expectStatusError(E.Status.None);
        escrow.cancel(bytes32(uint256(7)));
        expectStatusError(E.Status.None);
        escrow.refundExpired(bytes32(uint256(7)));
    }

    /// Odd prices must still pay out exactly the full price.
    function testFuzz_payoutAddsUp(uint256 price, uint256 ruling) public {
        price = bound(price, 1, T5);
        ruling = bound(ruling, 0, 3);
        E.Terms memory t = makeTerms(alice, commitmentId, price);
        id = t.agreementId;
        bytes memory sig = sign(t);
        vm.prank(alice);
        escrow.open(t, sig);
        vm.startPrank(lab);
        escrow.start(id);
        escrow.submitEvidence(id, 0);
        vm.stopPrank();
        vm.prank(alice);
        escrow.dispute{value: FEE}(id, "");
        kleros.giveRuling(escrow.getAgreement(id).disputeId, ruling);
        uint256 refunded = treasury.available(alice) - (T1 - price);
        assertEq(refunded + usdc.balanceOf(lab) + usdc.balanceOf(platform), price);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }
}
