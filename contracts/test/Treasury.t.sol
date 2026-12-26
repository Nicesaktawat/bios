// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {LongevityTreasury} from "../src/LongevityTreasury.sol";
import {ILongevityTreasury as T} from "../src/interfaces/ILongevityTreasury.sol";

contract TreasuryTest is Base {
    address alice = member(1);

    // balances

    function test_depositAndWithdraw() public {
        fund(alice, 5e6);
        vm.prank(alice);
        treasury.withdraw(2e6);
        assertEq(treasury.available(alice), 3e6);
        assertEq(usdc.balanceOf(alice), 2e6);
    }

    function test_cannotWithdrawMoreThanAvailable() public {
        fund(alice, 1e6);
        fund(member(2), 5e6);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(T.InsufficientAvailable.selector, 1e6, 1e6 + 1));
        treasury.withdraw(1e6 + 1);
    }

    function test_cannotWithdrawReservedFunds() public {
        commitMany(newOffer(5, 20), 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(T.InsufficientAvailable.selector, 0, 1));
        treasury.withdraw(1);
    }

    function test_zeroAmounts() public {
        vm.startPrank(alice);
        vm.expectRevert(T.ZeroAmount.selector);
        treasury.deposit(0);
        vm.expectRevert(T.ZeroAmount.selector);
        treasury.withdraw(0);
    }

    // offers

    function checkGroupPrice(uint32 count, uint256 price) internal {
        uint256 offerId = newOffer(1, 20);
        commitMany(offerId, count);
        vm.prank(lab);
        treasury.closeOffer(offerId);
        T.Offer memory o = treasury.getOffer(offerId);
        assertEq(uint8(o.status), uint8(T.OfferStatus.Active));
        assertEq(o.groupPrice, price);
        assertEq(treasury.priceAt(offerId, count), price);
    }

    function test_groupPrice_1() public {
        checkGroupPrice(1, T1);
    }

    function test_groupPrice_4() public {
        checkGroupPrice(4, T1);
    }

    function test_groupPrice_5() public {
        checkGroupPrice(5, T5);
    }

    function test_groupPrice_9() public {
        checkGroupPrice(9, T5);
    }

    function test_groupPrice_10() public {
        checkGroupPrice(10, T10);
    }

    function expectInvalid(T.OfferInput memory o) internal {
        vm.expectRevert(T.InvalidOffer.selector);
        treasury.createOffer(o);
    }

    function test_invalidOffers() public {
        T.OfferInput memory o = offerInput(5, 20);
        o.tierMinCounts[0] = 2;
        expectInvalid(o);
        o = offerInput(5, 20);
        o.tierMinCounts[2] = 5;
        expectInvalid(o);
        o = offerInput(5, 20);
        o.tierPrices[2] = T5 + 1;
        expectInvalid(o);
        o = offerInput(5, 20);
        o.tierPrices[2] = 0;
        expectInvalid(o);
        o = offerInput(5, 20);
        o.tierPrices = new uint256[](2);
        expectInvalid(o);
        expectInvalid(offerInput(0, 20));
        expectInvalid(offerInput(21, 20));
        o = offerInput(5, 20);
        o.closesAt = uint64(block.timestamp);
        expectInvalid(o);
        o = offerInput(5, 20);
        o.bookBy = o.closesAt;
        expectInvalid(o);
        o = offerInput(5, 20);
        o.uncommitBy = o.closesAt + 1;
        expectInvalid(o);
        o = offerInput(5, 20);
        o.tierMinCounts = new uint32[](0);
        o.tierPrices = new uint256[](0);
        expectInvalid(o);
    }

    function test_closeRules() public {
        uint256 offerId = newOffer(2, 20);
        commitMany(offerId, 1);
        vm.prank(lab);
        vm.expectRevert(T.CannotCloseYet.selector); // below the minimum
        treasury.closeOffer(offerId);

        fund(member(2), T1);
        vm.prank(member(2));
        treasury.commit(offerId);
        vm.prank(stranger);
        vm.expectRevert(T.CannotCloseYet.selector); // only the lab may close early
        treasury.closeOffer(offerId);

        skip(1 days);
        vm.prank(stranger);
        treasury.closeOffer(offerId);
        vm.expectRevert(T.OfferNotOpen.selector);
        treasury.closeOffer(offerId);
    }

    function test_failedOfferReturnsFunds() public {
        uint256 offerId = newOffer(5, 20);
        uint256 id = commitMany(offerId, 4);
        vm.expectRevert(T.CannotReleaseYet.selector);
        treasury.releaseCommitment(id);

        skip(1 days);
        treasury.closeOffer(offerId);
        assertEq(uint8(treasury.getOffer(offerId).status), uint8(T.OfferStatus.Failed));

        vm.prank(stranger);
        treasury.releaseCommitment(id);
        assertEq(treasury.available(alice), T1);
        assertEq(treasury.reserved(alice), 0);
        vm.expectRevert(T.CommitmentNotReserved.selector);
        treasury.releaseCommitment(id);
    }

    // commitments

    function test_commitNeedsFunds() public {
        uint256 offerId = newOffer(5, 20);
        fund(alice, T1 - 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(T.InsufficientAvailable.selector, T1 - 1, T1));
        treasury.commit(offerId);
    }

    function test_noDoubleCommit() public {
        uint256 offerId = newOffer(5, 20);
        commitMany(offerId, 1);
        fund(alice, T1);
        vm.prank(alice);
        vm.expectRevert(T.AlreadyCommitted.selector);
        treasury.commit(offerId);
    }

    function test_capacity() public {
        uint256 offerId = newOffer(1, 2);
        commitMany(offerId, 2);
        fund(member(3), T1);
        vm.prank(member(3));
        vm.expectRevert(T.OfferFull.selector);
        treasury.commit(offerId);
    }

    function test_uncommitThenRecommit() public {
        uint256 offerId = newOffer(5, 20);
        uint256 id = commitMany(offerId, 1);
        vm.prank(stranger);
        vm.expectRevert(T.WrongMember.selector);
        treasury.uncommit(id);

        vm.startPrank(alice);
        treasury.uncommit(id);
        assertEq(treasury.available(alice), T1);
        assertEq(treasury.getOffer(offerId).count, 0);
        vm.expectRevert(T.CommitmentNotReserved.selector);
        treasury.uncommit(id);
        assertEq(treasury.commit(offerId), id + 1);
        assertEq(treasury.getOffer(offerId).count, 1);
    }

    function test_commitmentsAreFinalAfterUncommitBy() public {
        uint256 offerId = newOffer(5, 20);
        uint256 id = commitMany(offerId, 5);
        vm.warp(treasury.getOffer(offerId).input.uncommitBy + 1);
        vm.prank(alice);
        vm.expectRevert(T.UncommitDeadlinePassed.selector);
        treasury.uncommit(id);

        vm.warp(treasury.getOffer(offerId).input.uncommitBy);
        vm.prank(alice);
        treasury.uncommit(id);
        assertEq(treasury.getOffer(offerId).count, 4);
    }

    function test_noCommitOrUncommitAfterDeadlineOrClose() public {
        uint256 offerId = newOffer(1, 20);
        uint256 id = commitMany(offerId, 1);
        fund(member(2), T1);
        uint256 snap = vm.snapshotState();

        skip(1 days); // deadline passed, nobody closed yet
        vm.prank(alice);
        vm.expectRevert(T.OfferNotOpen.selector);
        treasury.uncommit(id);
        vm.prank(member(2));
        vm.expectRevert(T.OfferNotOpen.selector);
        treasury.commit(offerId);

        vm.revertToState(snap);
        vm.prank(lab);
        treasury.closeOffer(offerId);
        vm.prank(alice);
        vm.expectRevert(T.OfferNotOpen.selector);
        treasury.uncommit(id);
        vm.prank(member(2));
        vm.expectRevert(T.OfferNotOpen.selector);
        treasury.commit(offerId);
    }

    function test_releaseUnusedOnlyAfterBookBy() public {
        uint256 offerId = newOffer(1, 20);
        uint256 id = commitMany(offerId, 1);
        vm.prank(lab);
        treasury.closeOffer(offerId);
        vm.warp(treasury.getOffer(offerId).input.bookBy);
        vm.expectRevert(T.CannotReleaseYet.selector);
        treasury.releaseCommitment(id);
        skip(1);
        treasury.releaseCommitment(id);
        assertEq(treasury.available(alice), T1);
    }

    function test_unknownIds() public {
        vm.expectRevert(T.OfferNotOpen.selector);
        treasury.commit(99);
        vm.expectRevert(T.OfferNotOpen.selector);
        treasury.closeOffer(99);
        vm.expectRevert(T.CannotReleaseYet.selector);
        treasury.releaseCommitment(99);
        vm.expectRevert(T.WrongMember.selector);
        treasury.uncommit(99);
    }

    // access

    function test_onlyEscrow() public {
        vm.startPrank(stranger);
        vm.expectRevert(T.OnlyEscrow.selector);
        treasury.consume(1, alice, lab, 1);
        vm.expectRevert(T.OnlyEscrow.selector);
        treasury.credit(stranger, 1);
    }

    function test_escrowLinkIsPermanent() public {
        vm.expectRevert(T.EscrowAlreadySet.selector);
        treasury.setEscrow(stranger);
        LongevityTreasury fresh = new LongevityTreasury(address(usdc));
        vm.expectRevert(T.ZeroAddress.selector);
        fresh.setEscrow(address(0));
        vm.prank(stranger);
        vm.expectRevert(T.OnlyDeployer.selector);
        fresh.setEscrow(stranger);
    }
}
