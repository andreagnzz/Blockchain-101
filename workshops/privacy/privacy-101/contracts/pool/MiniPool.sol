// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24;

import "./IMiniPool.sol";
import "./IVerifier.sol";
import "./IncrementalMerkleTree.sol";

interface IAssociationProvider {
    function isKnownAssociationRoot(bytes32 root) external view returns (bool);
}

/// @notice Fixed-denomination ETH pool: deposit a commitment, withdraw with a
/// zero-knowledge proof of membership and a nullifier.
contract MiniPool is IMiniPoolAssociation, IncrementalMerkleTree {
    uint256 public constant DENOMINATION = 0.001 ether;

    IVerifier public immutable verifier;
    IVerifier public immutable associationVerifier;
    IAssociationProvider public immutable provider;

    mapping(bytes32 => bool) public isSpent;
    mapping(bytes32 => bool) public isCommitted;

    constructor(
        IVerifier verifier_,
        IVerifier associationVerifier_,
        IAssociationProvider provider_
    ) IncrementalMerkleTree(20) {
        verifier = verifier_;
        associationVerifier = associationVerifier_;
        provider = provider_;
    }

    function deposit(bytes32 commitment) external payable {
        require(msg.value == DENOMINATION, "wrong amount");
        // The same commitment twice would share one nullifier: only one of the two deposits could ever be withdrawn.
        require(!isCommitted[commitment], "commitment already used");
        isCommitted[commitment] = true;
        uint32 leafIndex = _insert(commitment);
        emit Deposit(commitment, leafIndex, block.timestamp);
    }

    function withdraw(
        bytes calldata proof,
        bytes32 root,
        bytes32 nullifierHash,
        address payable recipient,
        address payable relayer,
        uint256 fee
    ) external {
        _checkWithdrawal(root, nullifierHash, fee);

        bytes32[] memory inputs = new bytes32[](5);
        inputs[0] = root;
        inputs[1] = nullifierHash;
        inputs[2] = bytes32(uint256(uint160(address(recipient))));
        inputs[3] = bytes32(uint256(uint160(address(relayer))));
        inputs[4] = bytes32(fee);
        require(verifier.verify(proof, inputs), "invalid proof");

        _payOut(nullifierHash, recipient, relayer, fee);
    }

    function withdrawWithAssociation(
        bytes calldata proof,
        bytes32 root,
        bytes32 associationRoot,
        bytes32 nullifierHash,
        address payable recipient,
        address payable relayer,
        uint256 fee
    ) external {
        _checkWithdrawal(root, nullifierHash, fee);
        require(provider.isKnownAssociationRoot(associationRoot), "unknown association root");

        bytes32[] memory inputs = new bytes32[](6);
        inputs[0] = root;
        inputs[1] = associationRoot;
        inputs[2] = nullifierHash;
        inputs[3] = bytes32(uint256(uint160(address(recipient))));
        inputs[4] = bytes32(uint256(uint160(address(relayer))));
        inputs[5] = bytes32(fee);
        require(associationVerifier.verify(proof, inputs), "invalid proof");

        _payOut(nullifierHash, recipient, relayer, fee);
    }

    function _checkWithdrawal(bytes32 root, bytes32 nullifierHash, uint256 fee) internal view {
        require(fee <= DENOMINATION, "fee exceeds denomination");
        require(!isSpent[nullifierHash], "already spent");
        require(isKnownRoot(root), "unknown root");
    }

    /// @dev The nullifier is marked as spent before any ETH leaves the contract.
    function _payOut(bytes32 nullifierHash, address payable recipient, address payable relayer, uint256 fee) internal {
        isSpent[nullifierHash] = true;

        (bool okRecipient, ) = recipient.call{value: DENOMINATION - fee}("");
        require(okRecipient, "recipient transfer failed");
        if (fee > 0) {
            (bool okRelayer, ) = relayer.call{value: fee}("");
            require(okRelayer, "relayer transfer failed");
        }

        emit Withdrawal(recipient, nullifierHash, relayer, fee);
    }
}
