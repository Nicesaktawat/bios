// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ILongevityTreasury} from "./interfaces/ILongevityTreasury.sol";

/// @notice Testnet prototype, not audited.
/// Invariant: sum(available) + sum(reserved) == tokens held, ignoring direct transfers, which are never credited.
contract LongevityTreasury is ILongevityTreasury, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_TIERS = 10;

    address public immutable token;
    address private immutable deployer;
    address public escrow;

    mapping(address member => uint256) public available;
    mapping(address member => uint256) public reserved;
    mapping(uint256 offerId => mapping(address member => uint256)) public activeCommitment;

    mapping(uint256 => Offer) private offers;
    mapping(uint256 => Commitment) private commitments;
    uint256 public offerCount; // ids start at 1
    uint256 public commitmentCount; // ids start at 1

    modifier onlyEscrow() {
        if (msg.sender != escrow) revert OnlyEscrow();
        _;
    }

    constructor(address token_) {
        if (token_ == address(0)) revert ZeroAddress();
        token = token_;
        deployer = msg.sender;
    }

    /// @notice One time only. The link can never change afterwards.
    function setEscrow(address escrow_) external {
        if (msg.sender != deployer) revert OnlyDeployer();
        if (escrow != address(0)) revert EscrowAlreadySet();
        if (escrow_ == address(0)) revert ZeroAddress();
        escrow = escrow_;
        emit EscrowSet(escrow_);
    }

    // ---------------------------------------------------------------- balances

    function deposit(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        available[msg.sender] += amount;
        emit Deposited(msg.sender, amount);
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
    }

    function withdraw(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        _takeAvailable(msg.sender, amount);
        emit Withdrawn(msg.sender, amount);
        IERC20(token).safeTransfer(msg.sender, amount);
    }

    // ------------------------------------------------------------------ offers

    function createOffer(OfferInput calldata input) external returns (uint256 offerId) {
        uint256 tiers = input.tierMinCounts.length;
        if (
            tiers == 0 || tiers > MAX_TIERS || tiers != input.tierPrices.length || input.tierMinCounts[0] != 1
                || input.tierPrices[tiers - 1] == 0 || input.minCommitments == 0
                || input.minCommitments > input.capacity || input.closesAt <= block.timestamp
                || input.uncommitBy > input.closesAt || input.bookBy <= input.closesAt
        ) revert InvalidOffer();
        for (uint256 i = 1; i < tiers; i++) {
            if (input.tierMinCounts[i] <= input.tierMinCounts[i - 1] || input.tierPrices[i] > input.tierPrices[i - 1]) {
                revert InvalidOffer();
            }
        }

        offerId = ++offerCount;
        Offer storage offer = offers[offerId];
        offer.provider = msg.sender;
        offer.status = OfferStatus.Open;
        offer.input = input;
        emit OfferCreated(offerId, msg.sender, input);
    }

    function closeOffer(uint256 offerId) external {
        Offer storage offer = offers[offerId];
        if (offer.status != OfferStatus.Open) revert OfferNotOpen();

        uint32 count = offer.count;
        bool enough = count >= offer.input.minCommitments;
        bool expired = block.timestamp >= offer.input.closesAt;
        if (!expired && !(enough && msg.sender == offer.provider)) revert CannotCloseYet();

        if (enough) {
            offer.status = OfferStatus.Active;
            offer.groupPrice = _priceAt(offer.input, count);
        } else {
            offer.status = OfferStatus.Failed;
        }
        emit OfferClosed(offerId, enough, offer.groupPrice, count);
    }

    // ------------------------------------------------------------- commitments

    function commit(uint256 offerId) external returns (uint256 commitmentId) {
        Offer storage offer = offers[offerId];
        _requireOpen(offer);
        if (offer.count >= offer.input.capacity) revert OfferFull();
        if (activeCommitment[offerId][msg.sender] != 0) revert AlreadyCommitted();

        // The final group price is unknown, so reserve the highest tier.
        uint256 amount = offer.input.tierPrices[0];
        _takeAvailable(msg.sender, amount);
        reserved[msg.sender] += amount;

        commitmentId = ++commitmentCount;
        uint32 count = ++offer.count;
        activeCommitment[offerId][msg.sender] = commitmentId;
        commitments[commitmentId] = Commitment(msg.sender, CommitmentStatus.Reserved, offerId, amount);
        emit Committed(commitmentId, offerId, msg.sender, amount, count);
    }

    function uncommit(uint256 commitmentId) external {
        Commitment storage c = commitments[commitmentId];
        if (c.member != msg.sender) revert WrongMember();
        Offer storage offer = offers[c.offerId];
        _requireOpen(offer);
        if (block.timestamp > offer.input.uncommitBy) revert UncommitDeadlinePassed();
        _endCommitment(commitmentId, c, CommitmentStatus.Released, 0);
        emit Uncommitted(commitmentId, c.offerId, msg.sender, --offer.count);
    }

    function releaseCommitment(uint256 commitmentId) external {
        Commitment storage c = commitments[commitmentId];
        Offer storage offer = offers[c.offerId];
        bool unused = offer.status == OfferStatus.Active && block.timestamp > offer.input.bookBy;
        if (offer.status != OfferStatus.Failed && !unused) revert CannotReleaseYet();
        _endCommitment(commitmentId, c, CommitmentStatus.Released, 0);
        emit CommitmentReleased(commitmentId, c.offerId, c.member);
    }

    // ------------------------------------------------------------- escrow only

    function consume(uint256 commitmentId, address member, address provider, uint256 price)
        external
        onlyEscrow
        nonReentrant
    {
        Commitment storage c = commitments[commitmentId];
        Offer storage offer = offers[c.offerId];
        if (c.member != member) revert WrongMember();
        if (offer.status != OfferStatus.Active) revert OfferNotActive();
        if (offer.provider != provider) revert WrongProvider();
        if (block.timestamp > offer.input.bookBy) revert BookingDeadlinePassed();
        if (price == 0) revert ZeroAmount();
        if (price > offer.groupPrice) revert PriceAboveGroupPrice();

        _endCommitment(commitmentId, c, CommitmentStatus.Consumed, price);
        emit CommitmentConsumed(commitmentId, c.offerId, member, price, c.reserved - price);
        IERC20(token).safeTransfer(msg.sender, price);
    }

    function credit(address member, uint256 amount) external onlyEscrow nonReentrant {
        available[member] += amount;
        emit Credited(member, amount);
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
    }

    // ------------------------------------------------------------------- views

    function getOffer(uint256 offerId) external view returns (Offer memory) {
        return offers[offerId];
    }

    function getCommitment(uint256 commitmentId) external view returns (Commitment memory) {
        return commitments[commitmentId];
    }

    function priceAt(uint256 offerId, uint32 count) external view returns (uint256) {
        if (offers[offerId].status == OfferStatus.None) revert InvalidOffer();
        return _priceAt(offers[offerId].input, count);
    }

    // ---------------------------------------------------------------- internal

    function _requireOpen(Offer storage offer) private view {
        if (offer.status != OfferStatus.Open || block.timestamp >= offer.input.closesAt) revert OfferNotOpen();
    }

    function _takeAvailable(address member, uint256 amount) private {
        uint256 balance = available[member];
        if (balance < amount) revert InsufficientAvailable(balance, amount);
        available[member] = balance - amount;
    }

    /// @dev Ends the reservation; everything except `spent` returns to the member. `c.reserved` is kept as history.
    function _endCommitment(uint256 id, Commitment storage c, CommitmentStatus status, uint256 spent) private {
        if (c.status != CommitmentStatus.Reserved) revert CommitmentNotReserved();
        address member = c.member;
        if (activeCommitment[c.offerId][member] == id) delete activeCommitment[c.offerId][member];
        c.status = status;
        reserved[member] -= c.reserved;
        available[member] += c.reserved - spent;
    }

    function _priceAt(OfferInput storage input, uint32 count) private view returns (uint256 price) {
        price = input.tierPrices[0];
        for (uint256 i = 1; i < input.tierMinCounts.length && count >= input.tierMinCounts[i]; i++) {
            price = input.tierPrices[i];
        }
    }
}
