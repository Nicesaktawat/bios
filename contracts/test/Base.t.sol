// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {LongevityTreasury} from "../src/LongevityTreasury.sol";
import {ServiceEscrow} from "../src/ServiceEscrow.sol";
import {ILongevityTreasury} from "../src/interfaces/ILongevityTreasury.sol";
import {IServiceEscrow} from "../src/interfaces/IServiceEscrow.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {MockKleros} from "../src/mocks/MockKleros.sol";

abstract contract Base is Test {
    uint256 constant T1 = 1_500000;
    uint256 constant T5 = 1_300000;
    uint256 constant T10 = 1_100000;

    MockUSDC usdc;
    MockKleros kleros;
    LongevityTreasury treasury;
    ServiceEscrow escrow;

    address lab;
    uint256 labKey;
    address platform = makeAddr("platform");
    address stranger = makeAddr("stranger");

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        (lab, labKey) = makeAddrAndKey("lab");
        usdc = new MockUSDC();
        kleros = new MockKleros();
        treasury = new LongevityTreasury(address(usdc));
        escrow = new ServiceEscrow(
            treasury,
            platform,
            ServiceEscrow.KlerosConfig(kleros, kleros, kleros, abi.encode(uint256(8), uint256(3)), "{}", "")
        );
        treasury.setEscrow(address(escrow));
    }

    function member(uint256 i) internal pure returns (address) {
        return address(uint160(0x10000 + i));
    }

    function fund(address who, uint256 amount) internal {
        usdc.mint(who, amount);
        vm.startPrank(who);
        usdc.approve(address(treasury), amount);
        treasury.deposit(amount);
        vm.stopPrank();
    }

    function offerInput(uint32 min, uint32 capacity) internal view returns (ILongevityTreasury.OfferInput memory o) {
        o.tierMinCounts = new uint32[](3);
        (o.tierMinCounts[0], o.tierMinCounts[1], o.tierMinCounts[2]) = (1, 5, 10);
        o.tierPrices = new uint256[](3);
        (o.tierPrices[0], o.tierPrices[1], o.tierPrices[2]) = (T1, T5, T10);
        o.minCommitments = min;
        o.capacity = capacity;
        o.uncommitBy = uint64(block.timestamp + 12 hours);
        o.closesAt = uint64(block.timestamp + 1 days);
        o.bookBy = uint64(block.timestamp + 2 days);
        o.serviceRef = bytes32(uint256(0x5e));
    }

    function newOffer(uint32 min, uint32 capacity) internal returns (uint256) {
        ILongevityTreasury.OfferInput memory o = offerInput(min, capacity);
        vm.prank(lab);
        return treasury.createOffer(o);
    }

    /// Funds and commits members 1..n. Returns member 1's commitment.
    function commitMany(uint256 offerId, uint256 n) internal returns (uint256 first) {
        for (uint256 i = 1; i <= n; i++) {
            fund(member(i), T1);
            vm.prank(member(i));
            uint256 id = treasury.commit(offerId);
            if (i == 1) first = id;
        }
    }

    function makeTerms(address who, uint256 commitmentId, uint256 price)
        internal
        view
        returns (IServiceEscrow.Terms memory t)
    {
        t.agreementId = keccak256(abi.encode("agreement", who, commitmentId));
        t.member = who;
        t.provider = lab;
        t.commitmentId = commitmentId;
        t.price = price;
        t.feeBps = 500;
        t.quoteExpiry = uint64(block.timestamp + 10 minutes);
        t.cancelBy = uint64(block.timestamp + 1 hours);
        t.deliverBy = uint64(block.timestamp + 1 days);
        t.reviewWindow = 1 hours;
        t.termsCommitment = keccak256("salted terms");
    }

    function sign(IServiceEscrow.Terms memory t) internal view returns (bytes memory) {
        return signWith(labKey, t);
    }

    function signWith(uint256 key, IServiceEscrow.Terms memory t) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, escrow.hashTerms(t));
        return abi.encodePacked(r, s, v);
    }
}
