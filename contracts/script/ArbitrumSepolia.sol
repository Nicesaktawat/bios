// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// Circle test USDC and the Kleros V2 testnet deployment. The fork test checks these same addresses.
library ArbitrumSepolia {
    uint256 internal constant CHAIN_ID = 421614;
    address internal constant USDC = 0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d;
    address internal constant KLEROS = 0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479;
    address internal constant TEMPLATE_REGISTRY = 0xe763d31Cb096B4bc7294012B78FC7F148324ebcb;
    address internal constant EVIDENCE_MODULE = 0xA88A9a25cE7f1d8b3941dA3b322Ba91D009E1397;
}
