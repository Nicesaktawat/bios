// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {ILongevityTreasury} from "./interfaces/ILongevityTreasury.sol";
import {IServiceEscrow} from "./interfaces/IServiceEscrow.sol";
import {IArbitratorV2, IArbitrableV2, IDisputeTemplateRegistry, IEvidenceModule} from "./interfaces/IKleros.sol";

/// @notice Testnet prototype, not audited.
/// Invariant: tokens held == sum of prices of agreements that are not closed.
contract ServiceEscrow is IServiceEscrow, IArbitrableV2, EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint16 public constant FEE_BPS = 500;
    uint32 public constant MIN_REVIEW_WINDOW = 1 hours; // so the member always has time to dispute
    uint32 public constant MAX_REVIEW_WINDOW = 30 days;
    // Same ids as contracts/kleros/dispute-template.json. 3 splits, and so does 0 (jurors refused).
    uint256 private constant RULING_REFUND = 1;
    uint256 private constant RULING_PAY_PROVIDER = 2;
    uint256 public constant RULING_CHOICES = 3;

    bytes32 public constant TERMS_TYPEHASH = keccak256(
        "Terms(bytes32 agreementId,address member,address provider,uint256 commitmentId,uint256 price,uint16 feeBps,uint64 quoteExpiry,uint64 cancelBy,uint64 deliverBy,uint32 reviewWindow,bytes32 termsCommitment)"
    );

    struct KlerosConfig {
        IArbitratorV2 arbitrator;
        IDisputeTemplateRegistry templateRegistry;
        IEvidenceModule evidenceModule;
        bytes extraData; // abi.encode(courtId, minJurors)
        string templateData;
        string templateMappings;
    }

    ILongevityTreasury public immutable treasury;
    IERC20 public immutable token;
    address public immutable platform;
    IArbitratorV2 public immutable arbitrator;
    IEvidenceModule public immutable evidenceModule;
    uint256 public immutable templateId;
    bytes public arbitratorExtraData;

    mapping(bytes32 agreementId => Agreement) private agreements;
    mapping(bytes32 agreementId => SettlementProposal) private proposals;
    mapping(uint256 disputeId => bytes32) public agreementOfDispute;

    constructor(ILongevityTreasury treasury_, address platform_, KlerosConfig memory kleros)
        EIP712("ServiceEscrow", "1")
    {
        if (platform_ == address(0) || address(kleros.arbitrator) == address(0)) revert ZeroAddress();
        treasury = treasury_;
        token = IERC20(treasury_.token());
        platform = platform_;
        arbitrator = kleros.arbitrator;
        evidenceModule = kleros.evidenceModule;
        arbitratorExtraData = kleros.extraData;
        templateId = kleros.templateRegistry.setDisputeTemplate("", kleros.templateData, kleros.templateMappings);
    }

    // ----------------------------------------------------------------- opening

    function open(Terms calldata t, bytes calldata providerSig) external nonReentrant {
        if (msg.sender != t.member) revert OnlyMember();
        if (
            t.agreementId == bytes32(0) || t.feeBps != FEE_BPS || t.deliverBy <= block.timestamp
                || t.cancelBy > t.deliverBy || t.reviewWindow < MIN_REVIEW_WINDOW || t.reviewWindow > MAX_REVIEW_WINDOW
        ) revert InvalidTerms();
        if (block.timestamp > t.quoteExpiry) revert QuoteExpired();
        if (agreements[t.agreementId].status != Status.None) revert AgreementExists();
        if (!SignatureChecker.isValidSignatureNow(t.provider, hashTerms(t), providerSig)) {
            revert BadProviderSignature();
        }

        Agreement storage a = agreements[t.agreementId];
        a.status = Status.Funded;
        a.member = t.member;
        a.provider = t.provider;
        a.commitmentId = t.commitmentId;
        a.price = t.price;
        a.cancelBy = t.cancelBy;
        a.deliverBy = t.deliverBy;
        a.reviewWindow = t.reviewWindow;
        a.termsCommitment = t.termsCommitment;
        emit AgreementOpened(t.agreementId, t.member, t.provider, t.commitmentId, t.price, t.termsCommitment);

        // Reverts unless this is the member's own unused commitment to this provider's active offer.
        treasury.consume(t.commitmentId, t.member, t.provider, t.price);
    }

    // ---------------------------------------------------------------- delivery

    function start(bytes32 id) external {
        Agreement storage a = agreements[id];
        if (msg.sender != a.provider) revert OnlyProvider();
        _requireStatus(a, Status.Funded);
        if (block.timestamp > a.deliverBy) revert DeadlinePassed();
        a.status = Status.InProgress;
        emit ServiceStarted(id);
    }

    function submitEvidence(bytes32 id, bytes32 evidenceCommitment) external {
        Agreement storage a = agreements[id];
        if (msg.sender != a.provider) revert OnlyProvider();
        _requireStatus(a, Status.InProgress);
        if (block.timestamp > a.deliverBy) revert DeadlinePassed();
        a.status = Status.EvidenceSubmitted;
        a.evidenceCommitment = evidenceCommitment;
        a.reviewEndsAt = uint64(block.timestamp) + a.reviewWindow;
        emit EvidenceCommitted(id, evidenceCommitment, a.reviewEndsAt);
    }

    // ----------------------------------------------------------------- closing

    function accept(bytes32 id) external nonReentrant {
        Agreement storage a = agreements[id];
        if (msg.sender != a.member) revert OnlyMember();
        _requireStatus(a, Status.EvidenceSubmitted);
        _close(id, a, Status.Settled, 0);
    }

    function finalize(bytes32 id) external nonReentrant {
        Agreement storage a = agreements[id];
        _requireStatus(a, Status.EvidenceSubmitted);
        if (block.timestamp <= a.reviewEndsAt) revert TooEarly();
        _close(id, a, Status.Settled, 0);
    }

    function cancel(bytes32 id) external nonReentrant {
        Agreement storage a = agreements[id];
        Status s = a.status;
        if (s == Status.None) revert WrongStatus(s);
        if (msg.sender == a.provider) {
            if (s != Status.Funded && s != Status.InProgress && s != Status.EvidenceSubmitted) revert WrongStatus(s);
        } else if (msg.sender == a.member) {
            if (s != Status.Funded) revert WrongStatus(s);
            if (block.timestamp > a.cancelBy) revert DeadlinePassed();
        } else {
            revert NotAllowed();
        }
        _close(id, a, Status.Refunded, a.price);
    }

    /// @notice Stops funds getting stuck when a provider takes a booking and disappears.
    function refundExpired(bytes32 id) external nonReentrant {
        Agreement storage a = agreements[id];
        if (a.status != Status.Funded && a.status != Status.InProgress) revert WrongStatus(a.status);
        if (block.timestamp <= a.deliverBy) revert TooEarly();
        _close(id, a, Status.Refunded, a.price);
    }

    // -------------------------------------------------------- agreed settlement

    function proposeSettlement(bytes32 id, uint256 toMember) external {
        Agreement storage a = agreements[id];
        _requireCanSettle(a);
        if (toMember > a.price) revert InvalidSettlement();
        proposals[id] = SettlementProposal(msg.sender, toMember);
        emit SettlementProposed(id, msg.sender, toMember);
    }

    function acceptSettlement(bytes32 id, uint256 toMember) external nonReentrant {
        Agreement storage a = agreements[id];
        _requireCanSettle(a);
        SettlementProposal memory p = proposals[id];
        if (p.by == address(0) || p.by == msg.sender || p.toMember != toMember) revert InvalidSettlement();
        Status status = toMember == a.price ? Status.Refunded : toMember == 0 ? Status.Settled : Status.SplitSettlement;
        _close(id, a, status, toMember);
    }

    // ---------------------------------------------------------------- disputes

    function dispute(bytes32 id, string calldata evidenceURI) external payable nonReentrant {
        Agreement storage a = agreements[id];
        if (msg.sender != a.member) revert OnlyMember();
        _requireStatus(a, Status.EvidenceSubmitted);
        if (block.timestamp > a.reviewEndsAt) revert DeadlinePassed();
        // Kleros keeps any excess as juror fees, so only the exact cost is accepted.
        uint256 cost = disputeFee();
        if (msg.value != cost) revert WrongArbitrationFee(cost);

        a.status = Status.Disputed;
        uint256 disputeId = arbitrator.createDispute{value: cost}(RULING_CHOICES, arbitratorExtraData);
        a.disputeId = disputeId;
        agreementOfDispute[disputeId] = id;

        emit DisputeRequest(arbitrator, disputeId, templateId);
        emit DisputeRequest(arbitrator, disputeId, disputeId, templateId, ""); // the court site finds evidence by the 3rd value
        emit DisputeOpened(id, disputeId);
        evidenceModule.submitEvidence(disputeId, evidenceURI);
    }

    function rule(uint256 disputeId, uint256 ruling) external nonReentrant {
        if (msg.sender != address(arbitrator)) revert OnlyArbitrator();
        bytes32 id = agreementOfDispute[disputeId];
        if (id == bytes32(0)) revert UnknownDispute();
        if (ruling > RULING_CHOICES) revert InvalidRuling();
        Agreement storage a = agreements[id];
        emit Ruling(arbitrator, disputeId, ruling);
        // Both sides settled while the court was deciding: the money has already moved.
        if (a.status != Status.Disputed) return;

        if (ruling == RULING_REFUND) _close(id, a, Status.Refunded, a.price);
        else if (ruling == RULING_PAY_PROVIDER) _close(id, a, Status.Settled, 0);
        else _close(id, a, Status.SplitSettlement, a.price / 2);
    }

    // ------------------------------------------------------------------- views

    function getAgreement(bytes32 id) external view returns (Agreement memory) {
        return agreements[id];
    }

    function getSettlementProposal(bytes32 id) external view returns (SettlementProposal memory) {
        return proposals[id];
    }

    function disputeFee() public view returns (uint256) {
        return arbitrator.arbitrationCost(arbitratorExtraData);
    }

    function hashTerms(Terms calldata t) public view returns (bytes32) {
        // Every field is a static type, so abi.encode of the struct equals the EIP-712 field encoding.
        return _hashTypedDataV4(keccak256(abi.encode(TERMS_TYPEHASH, t)));
    }

    // ---------------------------------------------------------------- internal

    function _requireStatus(Agreement storage a, Status expected) private view {
        if (a.status != expected) revert WrongStatus(a.status);
    }

    function _requireCanSettle(Agreement storage a) private view {
        if (msg.sender != a.member && msg.sender != a.provider) revert NotAllowed();
        Status s = a.status;
        if (s != Status.InProgress && s != Status.EvidenceSubmitted && s != Status.Disputed) revert WrongStatus(s);
    }

    /// @dev Pays out the full price once. The platform fee applies only to the provider's part.
    function _close(bytes32 id, Agreement storage a, Status status, uint256 toMember) private {
        a.status = status;
        uint256 providerPart = a.price - toMember;
        uint256 fee = providerPart * FEE_BPS / 10_000;
        emit AgreementClosed(id, status, toMember, providerPart - fee, fee);

        if (toMember > 0) {
            token.forceApprove(address(treasury), toMember);
            treasury.credit(a.member, toMember);
        }
        if (providerPart > 0) {
            token.safeTransfer(a.provider, providerPart - fee);
            if (fee > 0) token.safeTransfer(platform, fee);
        }
    }
}
