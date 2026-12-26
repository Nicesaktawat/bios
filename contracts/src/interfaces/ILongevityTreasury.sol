// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Separate member balances, purchase commitments and group pricing.
/// Holds no health data. `serviceRef` must be a random id, never a readable test name.
interface ILongevityTreasury {
    enum OfferStatus {
        None,
        Open,
        Active,
        Failed
    }

    enum CommitmentStatus {
        None,
        Reserved,
        Consumed,
        Released
    }

    struct OfferInput {
        uint32[] tierMinCounts; // first is always 1, strictly increasing
        uint256[] tierPrices; // never increasing
        uint32 minCommitments; // offer fails below this
        uint32 capacity;
        uint64 uncommitBy; // commitments are final after this, at most `closesAt`
        uint64 closesAt;
        uint64 bookBy; // unused commitments can be released after this
        bytes32 serviceRef;
    }

    struct Offer {
        address provider;
        OfferStatus status;
        uint32 count;
        uint256 groupPrice; // fixed when the offer closes, 0 before
        OfferInput input;
    }

    struct Commitment {
        address member;
        CommitmentStatus status;
        uint256 offerId;
        uint256 reserved;
    }

    event EscrowSet(address indexed escrow);
    event Deposited(address indexed member, uint256 amount);
    event Withdrawn(address indexed member, uint256 amount);
    event OfferCreated(uint256 indexed offerId, address indexed provider, OfferInput input);
    event OfferClosed(uint256 indexed offerId, bool activated, uint256 groupPrice, uint32 count);
    event Committed(
        uint256 indexed commitmentId, uint256 indexed offerId, address indexed member, uint256 reserved, uint32 count
    );
    event Uncommitted(uint256 indexed commitmentId, uint256 indexed offerId, address indexed member, uint32 count);
    event CommitmentReleased(uint256 indexed commitmentId, uint256 indexed offerId, address indexed member);
    event CommitmentConsumed(
        uint256 indexed commitmentId, uint256 indexed offerId, address indexed member, uint256 price, uint256 returned
    );
    event Credited(address indexed member, uint256 amount);

    error ZeroAmount();
    error InsufficientAvailable(uint256 available, uint256 needed);
    error InvalidOffer();
    error OfferNotOpen();
    error OfferNotActive();
    error UncommitDeadlinePassed();
    error OfferFull();
    error CannotCloseYet();
    error AlreadyCommitted();
    error CommitmentNotReserved();
    error CannotReleaseYet();
    error BookingDeadlinePassed();
    error PriceAboveGroupPrice();
    error WrongMember();
    error WrongProvider();
    error OnlyEscrow();
    error OnlyDeployer();
    error EscrowAlreadySet();
    error ZeroAddress();

    // Member
    function deposit(uint256 amount) external;
    /// @notice Available balance only. Reserved funds cannot be withdrawn.
    function withdraw(uint256 amount) external;
    /// @notice Reserves the highest tier price from the caller's available balance.
    function commit(uint256 offerId) external returns (uint256 commitmentId);
    /// @notice Only while the offer is open and up to its `uncommitBy`.
    function uncommit(uint256 commitmentId) external;

    // Provider
    function createOffer(OfferInput calldata input) external returns (uint256 offerId);

    // Provider once `minCommitments` is reached; anyone after `closesAt`
    function closeOffer(uint256 offerId) external;

    // Anyone, once the offer failed or `bookBy` passed. Funds always return to the member.
    function releaseCommitment(uint256 commitmentId) external;

    // Escrow only
    function consume(uint256 commitmentId, address member, address provider, uint256 price) external;
    /// @notice Pulls `amount` from the escrow and adds it to the member's available balance.
    function credit(address member, uint256 amount) external;

    // Views
    function token() external view returns (address);
    function escrow() external view returns (address);
    function available(address member) external view returns (uint256);
    function reserved(address member) external view returns (uint256);
    function activeCommitment(uint256 offerId, address member) external view returns (uint256 commitmentId);
    function getOffer(uint256 offerId) external view returns (Offer memory);
    function getCommitment(uint256 commitmentId) external view returns (Commitment memory);
    /// @notice Tier price for a number of commitments.
    function priceAt(uint256 offerId, uint32 count) external view returns (uint256);
}
