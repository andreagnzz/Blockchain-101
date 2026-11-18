// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24;

import "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import "./IVotingSolution.sol";
// Compiled for the local run of scripts/voting-solve.ts.
import "@semaphore-protocol/contracts/Semaphore.sol";
import "@semaphore-protocol/contracts/base/SemaphoreVerifier.sol";

contract Voting is IVotingSolution {
    ISemaphore public immutable semaphore;
    uint256 public immutable groupId;
    uint256 public immutable ballotId;

    mapping(uint256 => uint256) public tally;

    constructor(ISemaphore semaphore_) {
        semaphore = semaphore_;
        groupId = semaphore_.createGroup();
        ballotId = uint256(keccak256(abi.encode(block.chainid, address(this))));
    }

    function join(uint256 identityCommitment) external {
        semaphore.addMember(groupId, identityCommitment);
    }

    function vote(ISemaphore.SemaphoreProof calldata proof) external {
        require(proof.scope == ballotId, "wrong ballot");
        require(proof.message <= 1, "invalid option");
        semaphore.validateProof(groupId, proof);
        tally[proof.message]++;
    }
}
