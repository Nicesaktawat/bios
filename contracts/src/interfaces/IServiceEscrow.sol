// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice One lab-signed service agreement per commitment, from funding to settlement.
/// Payment depends on service delivery, never on lab values.
interface IServiceEscrow {
    enum Status {
        None,
        Funded,
        InProgress,
        EvidenceSubmitted,
        Disputed,
        Settled,
        Refunded,
        SplitSettlement
    }

    /// @dev EIP-712 type. Domain: name "ServiceEscrow", version "1", chain id, escrow address.
    /// Field order is part of the signature format. Reference: packages/protocol/src/chain/fixtures/terms-vector.json
    struct Terms {
        bytes32 agreementId; // random
        address member;
        address provider;
        uint256 commitmentId;
        uint256 price;
        uint16 feeBps; // must equal FEE_BPS, paid from the provider's side
        uint64 quoteExpiry;
        uint64 cancelBy;
        uint64 deliverBy;
        uint32 reviewWindow; // seconds, 1 hour to 30 days
        bytes32 termsCommitment; // salted commitment to the readable terms
    }

    struct Agreement {
        Status status;
        address member;
        address provider;
        uint256 commitmentId;
        uint256 price;
        uint64 cancelBy;
        uint64 deliverBy;
        uint32 reviewWindow;
        uint64 reviewEndsAt; // 0 until evidence is submitted
        bytes32 termsCommitment;
        bytes32 evidenceCommitment;
        uint256 disputeId; // meaningful only once disputed
    }

    struct SettlementProposal {
        address by; // zero when nobody has proposed
        uint256 toMember;
    }

    event AgreementOpened(
        bytes32 indexed agreementId,
        address indexed member,
        address indexed provider,
        uint256 commitmentId,
        uint256 price,
        bytes32 termsCommitment
    );
    event ServiceStarted(bytes32 indexed agreementId);
    event EvidenceCommitted(bytes32 indexed agreementId, bytes32 evidenceCommitment, uint64 reviewEndsAt);
    event DisputeOpened(bytes32 indexed agreementId, uint256 indexed disputeId);
    event SettlementProposed(bytes32 indexed agreementId, address indexed by, uint256 toMember);
    /// @notice Emitted once, when an agreement ends. Amounts always add up to the agreed price.
    event AgreementClosed(
        bytes32 indexed agreementId, Status status, uint256 toMember, uint256 toProvider, uint256 platformFee
    );

    error InvalidTerms();
    error AgreementExists();
    error QuoteExpired();
    error BadProviderSignature();
    error WrongStatus(Status current);
    error OnlyMember();
    error OnlyProvider();
    error OnlyArbitrator();
    error NotAllowed();
    error DeadlinePassed();
    error TooEarly();
    error WrongArbitrationFee(uint256 required);
    error InvalidSettlement();
    error UnknownDispute();
    error InvalidRuling();
    error ZeroAddress();

    // Member
    function open(Terms calldata terms, bytes calldata providerSig) external;
    function accept(bytes32 agreementId) external;
    /// @param evidenceURI Public forever. Build it with the protocol package's `disputeEvidence` helper only.
    /// @dev Send exactly `disputeFee()`. Kleros keeps any excess.
    function dispute(bytes32 agreementId, string calldata evidenceURI) external payable;

    // Member (Funded, up to `cancelBy`) or provider (any time before settlement or dispute)
    function cancel(bytes32 agreementId) external;

    // Member or provider, from the start of work until settlement, also while a dispute waits for its ruling.
    /// @notice Offers to end the agreement with `toMember` refunded and the rest paid to the provider.
    /// A new proposal from either side replaces the old one. Proposing does not extend the review window.
    function proposeSettlement(bytes32 agreementId, uint256 toMember) external;
    /// @notice Accepts the other side's proposal. `toMember` must match it, so it cannot change under the caller.
    function acceptSettlement(bytes32 agreementId, uint256 toMember) external;

    // Provider
    function start(bytes32 agreementId) external;
    function submitEvidence(bytes32 agreementId, bytes32 evidenceCommitment) external;

    // Anyone
    function finalize(bytes32 agreementId) external;
    function refundExpired(bytes32 agreementId) external;

    // Views
    function FEE_BPS() external view returns (uint16);
    function getAgreement(bytes32 agreementId) external view returns (Agreement memory);
    function getSettlementProposal(bytes32 agreementId) external view returns (SettlementProposal memory);
    function agreementOfDispute(uint256 disputeId) external view returns (bytes32);
    function disputeFee() external view returns (uint256);
    /// @notice The EIP-712 digest the provider signs.
    function hashTerms(Terms calldata terms) external view returns (bytes32);
}
