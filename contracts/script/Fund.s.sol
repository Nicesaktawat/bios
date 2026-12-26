// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {ArbitrumSepolia} from "./ArbitrumSepolia.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// Sends test ETH and USDC from the caller to the demo wallets in deployments/testnet-wallets.json.
contract Fund is Script {
    function run() external {
        require(block.chainid == ArbitrumSepolia.CHAIN_ID, "Arbitrum Sepolia only");
        IERC20 usdc = IERC20(ArbitrumSepolia.USDC);
        string memory json = vm.readFile("deployments/testnet-wallets.json");
        address lab = vm.parseJsonAddress(json, ".lab");
        address[] memory otherLabs = vm.parseJsonAddressArray(json, ".otherLabs"); // they only publish offers
        address[] memory members = vm.parseJsonAddressArray(json, ".members");

        vm.startBroadcast();
        payable(lab).transfer(0.002 ether);
        for (uint256 i; i < otherLabs.length; i++) {
            payable(otherLabs[i]).transfer(0.0002 ether);
        }
        for (uint256 i; i < members.length; i++) {
            // The first member spends 1.3 USDC per normal run and 1.5 per dispute, so 6 covers one dispute and
            // three normal runs. The others get their 1.5 back 15 minutes after each run.
            payable(members[i]).transfer(i == 0 ? 0.004 ether : 0.001 ether);
            usdc.transfer(members[i], i == 0 ? 6e6 : 1.5e6);
        }
        vm.stopBroadcast();
    }
}
