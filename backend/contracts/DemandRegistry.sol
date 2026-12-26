// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Append-only registry for testnet commitments. Stores no funds.
contract DemandRegistry {
    error InvalidCommitment();
    error AlreadyRegistered();

    mapping(address => mapping(bytes32 => bool)) public agents;
    mapping(address => mapping(bytes32 => bytes32)) public agreements;

    event AgentRegistered(address indexed owner, bytes32 indexed id);
    event AgreementRegistered(address indexed owner, bytes32 indexed id, bytes32 terms);

    function registerAgent(bytes32 id) external {
        if (id == bytes32(0)) revert InvalidCommitment();
        if (agents[msg.sender][id]) revert AlreadyRegistered();
        agents[msg.sender][id] = true;
        emit AgentRegistered(msg.sender, id);
    }

    function registerAgreement(bytes32 id, bytes32 terms) external {
        if (id == bytes32(0) || terms == bytes32(0)) revert InvalidCommitment();
        if (agreements[msg.sender][id] != bytes32(0)) revert AlreadyRegistered();
        agreements[msg.sender][id] = terms;
        emit AgreementRegistered(msg.sender, id, terms);
    }
}
