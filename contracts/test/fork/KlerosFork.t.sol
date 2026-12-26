// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ArbitrumSepolia} from "../../script/ArbitrumSepolia.sol";
import {LongevityTreasury} from "../../src/LongevityTreasury.sol";
import {ServiceEscrow} from "../../src/ServiceEscrow.sol";
import {ILongevityTreasury as T} from "../../src/interfaces/ILongevityTreasury.sol";
import {IServiceEscrow as E} from "../../src/interfaces/IServiceEscrow.sol";
import {IArbitratorV2, IDisputeTemplateRegistry, IEvidenceModule} from "../../src/interfaces/IKleros.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// Runs against real KlerosCore and Circle USDC on a local fork. Sends nothing to the network.
contract KlerosForkTest is Test {
    address constant KLEROS = ArbitrumSepolia.KLEROS;
    address constant REGISTRY = ArbitrumSepolia.TEMPLATE_REGISTRY;
    address constant EVIDENCE = ArbitrumSepolia.EVIDENCE_MODULE;
    IERC20 constant USDC = IERC20(ArbitrumSepolia.USDC);

    address alice = makeAddr("alice");
    address platform = makeAddr("platform");

    function test_realDisputeAndRuling() public {
        vm.createSelectFork("arbitrum_sepolia");
        (address lab, uint256 labKey) = makeAddrAndKey("lab");
        LongevityTreasury treasury = new LongevityTreasury(address(USDC));
        ServiceEscrow escrow = new ServiceEscrow(
            treasury,
            platform,
            ServiceEscrow.KlerosConfig(
                IArbitratorV2(KLEROS),
                IDisputeTemplateRegistry(REGISTRY),
                IEvidenceModule(EVIDENCE),
                abi.encode(uint256(8), uint256(3)),
                vm.readFile("kleros/dispute-template.json"),
                ""
            )
        );
        treasury.setEscrow(address(escrow));

        T.OfferInput memory o;
        o.tierMinCounts = new uint32[](1);
        o.tierMinCounts[0] = 1;
        o.tierPrices = new uint256[](1);
        o.tierPrices[0] = 1.5e6;
        (o.minCommitments, o.capacity) = (1, 1);
        (o.closesAt, o.bookBy) = (uint64(block.timestamp + 1 hours), uint64(block.timestamp + 2 hours));
        vm.prank(lab);
        uint256 offerId = treasury.createOffer(o);

        deal(address(USDC), alice, 1.5e6);
        vm.deal(alice, 1 ether);
        vm.startPrank(alice);
        USDC.approve(address(treasury), 1.5e6);
        treasury.deposit(1.5e6);
        uint256 commitmentId = treasury.commit(offerId);
        vm.stopPrank();
        vm.prank(lab);
        treasury.closeOffer(offerId);

        E.Terms memory t = E.Terms({
            agreementId: keccak256("fork"),
            member: alice,
            provider: lab,
            commitmentId: commitmentId,
            price: 1.5e6,
            feeBps: 500,
            quoteExpiry: uint64(block.timestamp + 1 hours),
            cancelBy: uint64(block.timestamp),
            deliverBy: uint64(block.timestamp + 1 days),
            reviewWindow: 1 hours,
            termsCommitment: keccak256("salted")
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(labKey, escrow.hashTerms(t));
        vm.prank(alice);
        escrow.open(t, abi.encodePacked(r, s, v));
        vm.startPrank(lab);
        escrow.start(t.agreementId);
        escrow.submitEvidence(t.agreementId, keccak256("evidence"));
        vm.stopPrank();

        uint256 fee = escrow.disputeFee();
        assertEq(fee, 0.00081 ether);
        uint256 klerosBefore = KLEROS.balance;
        vm.prank(alice);
        escrow.dispute{value: fee}(t.agreementId, '{"name":"Dispute","description":"Fork test"}');
        assertEq(KLEROS.balance, klerosBefore + fee);

        uint256 disputeId = escrow.getAgreement(t.agreementId).disputeId;
        assertEq(escrow.agreementOfDispute(disputeId), t.agreementId);
        assertKlerosKnows(disputeId, address(escrow));

        vm.prank(KLEROS);
        escrow.rule(disputeId, 1);
        assertEq(uint8(escrow.getAgreement(t.agreementId).status), uint8(E.Status.Refunded));
        assertEq(treasury.available(alice), 1.5e6);
    }

    /// KlerosCore's own record must name our escrow as the arbitrable.
    function assertKlerosKnows(uint256 disputeId, address escrow) internal view {
        (bool ok, bytes memory data) = KLEROS.staticcall(abi.encodeWithSignature("disputes(uint256)", disputeId));
        assertTrue(ok);
        (uint96 court, address arbitrable) = abi.decode(data, (uint96, address));
        assertEq(court, 8);
        assertEq(arbitrable, escrow);
    }
}
