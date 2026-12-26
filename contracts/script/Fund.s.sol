// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// Sends test ETH and USDC from the caller to the demo wallets in deployments/testnet-wallets.json.
contract Fund is Script {
    function run() external {
        require(block.chainid == 421614, "Arbitrum Sepolia only");
        IERC20 usdc = IERC20(0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d);
        string memory json = vm.readFile("deployments/testnet-wallets.json");
        address lab = vm.parseJsonAddress(json, ".lab");
        address[] memory members = vm.parseJsonAddressArray(json, ".members");

        vm.startBroadcast();
        payable(lab).transfer(0.002 ether);
        for (uint256 i; i < members.length; i++) {
            // The first member also pays for the disputed booking and its Kleros fee.
            payable(members[i]).transfer(i == 0 ? 0.004 ether : 0.001 ether);
            usdc.transfer(members[i], i == 0 ? 3e6 : 1.5e6);
        }
        vm.stopBroadcast();
    }
}
