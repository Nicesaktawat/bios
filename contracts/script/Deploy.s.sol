// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {LongevityTreasury} from "../src/LongevityTreasury.sol";
import {ServiceEscrow} from "../src/ServiceEscrow.sol";
import {IArbitratorV2, IDisputeTemplateRegistry, IEvidenceModule} from "../src/interfaces/IKleros.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {MockKleros} from "../src/mocks/MockKleros.sol";

/// Local chain: mocks. Arbitrum Sepolia: Circle test USDC and the real Kleros V2 court. Refuses any other chain.
/// PLATFORM_ADDRESS receives the platform fee and defaults to the deployer.
contract Deploy is Script {
    function run() external {
        address usdc;
        address arbitrator;
        address registry;
        address evidence;
        address platform = vm.envOr("PLATFORM_ADDRESS", msg.sender);

        vm.startBroadcast();
        if (block.chainid == 31337) {
            usdc = address(new MockUSDC());
            arbitrator = registry = evidence = address(new MockKleros());
        } else if (block.chainid == 421614) {
            usdc = 0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d;
            arbitrator = 0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479;
            registry = 0xe763d31Cb096B4bc7294012B78FC7F148324ebcb;
            evidence = 0xA88A9a25cE7f1d8b3941dA3b322Ba91D009E1397;
        } else {
            revert("testnet only");
        }

        LongevityTreasury treasury = new LongevityTreasury(usdc);
        ServiceEscrow escrow = new ServiceEscrow(
            treasury,
            platform,
            ServiceEscrow.KlerosConfig(
                IArbitratorV2(arbitrator),
                IDisputeTemplateRegistry(registry),
                IEvidenceModule(evidence),
                abi.encode(uint256(8), uint256(3)), // court 8 (small commercial disputes), 3 jurors
                vm.readFile("kleros/dispute-template.json"),
                ""
            )
        );
        treasury.setEscrow(address(escrow));
        vm.stopBroadcast();

        string memory o = "d";
        vm.serializeAddress(o, "usdc", usdc);
        vm.serializeAddress(o, "kleros", arbitrator);
        vm.serializeAddress(o, "platform", platform);
        vm.serializeAddress(o, "treasury", address(treasury));
        string memory json = vm.serializeAddress(o, "escrow", address(escrow));
        vm.writeJson(json, string.concat("deployments/", vm.toString(block.chainid), ".json"));
    }
}
