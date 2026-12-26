// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {ServiceEscrow} from "../src/ServiceEscrow.sol";
import {IServiceEscrow} from "../src/interfaces/IServiceEscrow.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// The vector is produced by viem, so this proves both sides agree on the signature format.
contract TermsVectorTest is Base {
    function test_matchesViem() public {
        string memory j = vm.readFile("../packages/protocol/src/chain/fixtures/terms-vector.json");
        IServiceEscrow.Terms memory t = IServiceEscrow.Terms({
            agreementId: vm.parseJsonBytes32(j, ".terms.agreementId"),
            member: vm.parseJsonAddress(j, ".terms.member"),
            provider: vm.parseJsonAddress(j, ".terms.provider"),
            commitmentId: vm.parseJsonUint(j, ".terms.commitmentId"),
            price: vm.parseJsonUint(j, ".terms.price"),
            feeBps: uint16(vm.parseJsonUint(j, ".terms.feeBps")),
            quoteExpiry: uint64(vm.parseJsonUint(j, ".terms.quoteExpiry")),
            cancelBy: uint64(vm.parseJsonUint(j, ".terms.cancelBy")),
            deliverBy: uint64(vm.parseJsonUint(j, ".terms.deliverBy")),
            reviewWindow: uint32(vm.parseJsonUint(j, ".terms.reviewWindow")),
            termsCommitment: vm.parseJsonBytes32(j, ".terms.termsCommitment")
        });
        address at = vm.parseJsonAddress(j, ".domain.verifyingContract");
        vm.chainId(vm.parseJsonUint(j, ".domain.chainId"));
        deployCodeTo(
            "ServiceEscrow.sol:ServiceEscrow",
            abi.encode(treasury, platform, ServiceEscrow.KlerosConfig(kleros, kleros, kleros, "", "{}", "")),
            at
        );
        bytes32 digest = ServiceEscrow(at).hashTerms(t);
        assertEq(digest, vm.parseJsonBytes32(j, ".digest"));
        assertEq(ECDSA.recover(digest, vm.parseJsonBytes(j, ".signature")), t.provider);
    }
}
