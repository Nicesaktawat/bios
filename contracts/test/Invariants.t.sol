// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {ILongevityTreasury as T} from "../src/interfaces/ILongevityTreasury.sol";
import {IServiceEscrow as E} from "../src/interfaces/IServiceEscrow.sol";

/// Random members, a lab, a judge and time passing. Successful steps are counted so an idle run is visible.
contract Handler is Base {
    uint256 constant MEMBERS = 6;
    uint256[] offerIds;
    uint256[] commitmentIds;
    bytes32[] agreementIds;
    uint256 public deposited;
    uint256 public withdrawn;
    mapping(bytes32 step => uint256) public done;

    function init() external {
        setUp();
        for (uint256 i; i < MEMBERS; i++) {
            fund(member(i), 20e6);
            deposited += 20e6;
            vm.deal(member(i), 100 ether);
        }
        offerIds.push(newOffer(2, 6));
        // Start mid-journey so runs reach the escrow: three open agreements, three unused commitments.
        for (uint256 i; i < MEMBERS; i++) {
            this.commit(i, 0);
        }
        this.closeOffer(0);
        for (uint256 i; i < 3; i++) {
            this.open(i, T5);
        }
        offerIds.push(newOffer(2, 6));
    }

    /// First commitment at or after `from` that can be opened (or released, once its time passed).
    function pick(uint256 from, bool toOpen) internal view returns (uint256) {
        for (uint256 i; i < commitmentIds.length; i++) {
            uint256 id = commitmentIds[(from % commitmentIds.length + i) % commitmentIds.length];
            T.Commitment memory c = treasury.getCommitment(id);
            T.Offer memory o = treasury.getOffer(c.offerId);
            if (c.status != T.CommitmentStatus.Reserved) continue;
            bool canOpen = o.status == T.OfferStatus.Active && block.timestamp <= o.input.bookBy;
            bool canRelease = o.status == T.OfferStatus.Failed
                || (o.status == T.OfferStatus.Active && block.timestamp > o.input.bookBy);
            if (toOpen ? canOpen : canRelease) return id;
        }
        return commitmentIds[from % commitmentIds.length];
    }

    function deposit(uint256 who, uint256 amount) external {
        amount = bound(amount, 1, 10e6);
        fund(member(who % MEMBERS), amount);
        deposited += amount;
    }

    function withdraw(uint256 who, uint256 amount) external {
        address m = member(who % MEMBERS);
        amount = bound(amount, 1, 12e6);
        vm.prank(m);
        treasury.withdraw(amount);
        withdrawn += amount;
        done["withdraw"]++;
    }

    function createOffer(uint32 min) external {
        offerIds.push(newOffer(uint32(bound(min, 1, 4)), 6));
    }

    function commit(uint256 who, uint256 o) external {
        uint256 offerId = offerIds[offerIds.length - 1 - (o % 2) % offerIds.length];
        vm.prank(member(who % MEMBERS));
        commitmentIds.push(treasury.commit(offerId));
        done["commit"]++;
    }

    function uncommit(uint256 c) external {
        uint256 id = commitmentIds[c % commitmentIds.length];
        vm.prank(treasury.getCommitment(id).member);
        treasury.uncommit(id);
    }

    function closeOffer(uint256 o) external {
        vm.prank(lab);
        treasury.closeOffer(offerIds[o % offerIds.length]);
        done["close"]++;
    }

    function release(uint256 c) external {
        treasury.releaseCommitment(pick(c, false));
        done["release"]++;
    }

    function open(uint256 c, uint256 price) external {
        uint256 id = pick(c, true);
        T.Commitment memory cm = treasury.getCommitment(id);
        E.Terms memory t = makeTerms(cm.member, id, bound(price, 1, treasury.getOffer(cm.offerId).groupPrice));
        bytes memory sig = sign(t);
        vm.prank(cm.member);
        escrow.open(t, sig);
        agreementIds.push(t.agreementId);
        done["open"]++;
    }

    /// Pushes an agreement one step along a randomly chosen path.
    function advance(uint256 a, uint256 path) external {
        bytes32 id = agreementIds[a % agreementIds.length];
        E.Agreement memory g = escrow.getAgreement(id);
        if (g.status == E.Status.Funded) {
            vm.prank(path % 8 == 0 ? g.member : lab);
            if (path % 8 == 0) escrow.cancel(id);
            else escrow.start(id);
        } else if (g.status == E.Status.InProgress) {
            vm.prank(lab);
            if (path % 8 == 0) escrow.cancel(id);
            else escrow.submitEvidence(id, bytes32(path));
        } else if (g.status == E.Status.EvidenceSubmitted) {
            vm.prank(g.member);
            if (path % 2 == 0) {
                escrow.accept(id);
                done["accept"]++;
            } else {
                escrow.dispute{value: 0.00081 ether}(id, "");
            }
        } else if (g.status == E.Status.Disputed) {
            vm.prank(kleros.judge());
            kleros.giveRuling(g.disputeId, path % 4);
            done["rule"]++;
        }
    }

    /// Both sides agree on a split, possibly while a dispute is open. The judge may still rule afterwards.
    function settle(uint256 a, uint256 toMember, bool memberProposes) external {
        bytes32 id = agreementIds[a % agreementIds.length];
        E.Agreement memory g = escrow.getAgreement(id);
        toMember = bound(toMember, 0, g.price);
        vm.prank(memberProposes ? g.member : lab);
        escrow.proposeSettlement(id, toMember);
        vm.prank(memberProposes ? lab : g.member);
        escrow.acceptSettlement(id, toMember);
        done["settle"]++;
        if (g.status == E.Status.Disputed) {
            vm.prank(kleros.judge());
            kleros.giveRuling(g.disputeId, toMember % 4);
        }
    }

    function timeout(uint256 a, bool expired) external {
        bytes32 id = agreementIds[a % agreementIds.length];
        if (expired) escrow.refundExpired(id);
        else escrow.finalize(id);
        done["timeout"]++;
    }

    function pass(uint256 time) external {
        skip(bound(time, 1 minutes, 8 hours));
    }

    // views for the invariants

    function sumBalances() external view returns (uint256 sum) {
        for (uint256 i; i < MEMBERS; i++) {
            sum += treasury.available(member(i)) + treasury.reserved(member(i));
        }
    }

    function sumReserved() external view returns (uint256 balances, uint256 active) {
        for (uint256 i; i < MEMBERS; i++) {
            balances += treasury.reserved(member(i));
        }
        for (uint256 i; i < commitmentIds.length; i++) {
            T.Commitment memory c = treasury.getCommitment(commitmentIds[i]);
            if (c.status == T.CommitmentStatus.Reserved) active += c.reserved;
        }
    }

    function sumOpen() external view returns (uint256 sum) {
        for (uint256 i; i < agreementIds.length; i++) {
            E.Agreement memory g = escrow.getAgreement(agreementIds[i]);
            if (uint8(g.status) <= uint8(E.Status.Disputed)) sum += g.price;
        }
    }

    function held() external view returns (uint256 inTreasury, uint256 inEscrow, uint256 paidOut) {
        inTreasury = usdc.balanceOf(address(treasury));
        inEscrow = usdc.balanceOf(address(escrow));
        paidOut = usdc.balanceOf(lab) + usdc.balanceOf(platform);
    }
}

contract InvariantsTest is Base {
    Handler h;

    function setUp() public override {
        h = new Handler();
        h.init();
        bytes4[] memory s = new bytes4[](13);
        s[0] = h.deposit.selector;
        s[1] = h.withdraw.selector;
        s[2] = h.createOffer.selector;
        s[3] = h.commit.selector;
        s[4] = h.uncommit.selector;
        s[5] = h.closeOffer.selector;
        s[6] = h.release.selector;
        s[7] = h.open.selector;
        s[8] = h.advance.selector;
        s[9] = h.timeout.selector;
        s[10] = h.pass.selector;
        s[11] = h.advance.selector; // twice as likely
        s[12] = h.settle.selector;
        targetContract(address(h));
        targetSelector(FuzzSelector(address(h), s));
    }

    function invariant_treasuryHoldsExactlyMemberBalances() public view {
        (uint256 inTreasury,,) = h.held();
        assertEq(h.sumBalances(), inTreasury);
    }

    function invariant_reservedMatchesActiveCommitments() public view {
        (uint256 balances, uint256 active) = h.sumReserved();
        assertEq(balances, active);
    }

    function invariant_escrowHoldsExactlyOpenAgreements() public view {
        (, uint256 inEscrow,) = h.held();
        assertEq(h.sumOpen(), inEscrow);
    }

    function invariant_noMoneyAppearsOrVanishes() public view {
        (uint256 inTreasury, uint256 inEscrow, uint256 paidOut) = h.held();
        assertEq(h.deposited(), h.withdrawn() + inTreasury + inEscrow + paidOut);
    }

    /// A fixed scenario through the same handler, proving it can reach every payout path.
    function test_handlerReachesAllPaths() public {
        for (uint256 i = 3; i < 6; i++) {
            h.open(i, T5);
        }
        for (uint256 i; i < 5; i++) {
            h.advance(i, 1);
            h.advance(i, 1);
            h.advance(i, 1); // dispute
            if (i < 4) h.advance(i, i); // ruling 0..3
            else h.settle(i, 0.4e6, true); // agreed, then a late ruling
        }
        h.advance(5, 0); // member cancels
        assertEq(h.done("rule"), 4);
        assertEq(h.done("settle"), 1);
        invariant_treasuryHoldsExactlyMemberBalances();
        invariant_reservedMatchesActiveCommitments();
        invariant_escrowHoldsExactlyOpenAgreements();
        invariant_noMoneyAppearsOrVanishes();
    }
}
