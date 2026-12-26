// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IArbitratorV2, IArbitrableV2, IDisputeTemplateRegistry, IEvidenceModule} from "../interfaces/IKleros.sol";

/// @dev Local chain only. Rulings come from whoever deployed it, so anything using it must be labelled "simulated".
contract MockKleros is IArbitratorV2, IDisputeTemplateRegistry, IEvidenceModule {
    uint256 public constant COST = 0.00081 ether;
    address public immutable judge = msg.sender;

    IArbitrableV2[] public arbitrables;
    uint256 public templateCount;

    event DisputeTemplate(uint256 indexed templateId, string templateData);
    event Evidence(uint256 indexed _arbitratorDisputeID, address indexed _party, string _evidence);

    error NotEnoughFees();
    error OnlyJudge();

    function arbitrationCost(bytes calldata) external pure returns (uint256) {
        return COST;
    }

    function createDispute(uint256, bytes calldata) external payable returns (uint256 disputeID) {
        if (msg.value < COST) revert NotEnoughFees();
        disputeID = arbitrables.length;
        arbitrables.push(IArbitrableV2(msg.sender));
        emit DisputeCreation(disputeID, IArbitrableV2(msg.sender));
    }

    function giveRuling(uint256 disputeID, uint256 ruling) external {
        if (msg.sender != judge) revert OnlyJudge();
        arbitrables[disputeID].rule(disputeID, ruling);
    }

    function setDisputeTemplate(string memory, string memory data, string memory) external returns (uint256 id) {
        id = templateCount++;
        emit DisputeTemplate(id, data);
    }

    function submitEvidence(uint256 disputeID, string calldata evidence) external {
        emit Evidence(disputeID, msg.sender, evidence);
    }
}
