// Part 6 runner: deploys Voting, then plays exercises 1 to 5 against EvaluatorVoting.
//
// Local (free, deploys its own Semaphore and evaluator):
//   npx hardhat run scripts/voting-solve.ts
// Sepolia (uses EVALUATOR_VOTING_ADDRESS and the Semaphore it stores):
//   npx hardhat run --network sepolia scripts/voting-solve.ts
//
// The off-chain group is rebuilt from the commitments this script joined, in order,
// and checked against the on-chain root: free RPC plans cap eth_getLogs at a few blocks.
import { ethers, network } from "hardhat";
import { Group, Identity, generateProof } from "@semaphore-protocol/core";
import { deployPoseidonT3, deployWorkshop, POSEIDON_T3 } from "./lib/deploy";
import { requireEnv } from "./lib/env";

const local = network.name === "hardhat";

async function deploySemaphore() {
  const poseidon = await deployPoseidonT3();
  const verifier = await (
    await ethers.getContractFactory("@semaphore-protocol/contracts/base/SemaphoreVerifier.sol:SemaphoreVerifier")
  ).deploy();
  await verifier.waitForDeployment();
  const semaphore = await (
    await ethers.getContractFactory("@semaphore-protocol/contracts/Semaphore.sol:Semaphore", {
      libraries: { [POSEIDON_T3]: poseidon.target },
    })
  ).deploy(verifier.target);
  await semaphore.waitForDeployment();
  return { semaphore: semaphore.target as string, poseidonT3: poseidon.target as string };
}

async function main() {
  const [student] = await ethers.getSigners();
  let evaluator: any;
  if (local) {
    const { semaphore, poseidonT3 } = await deploySemaphore();
    evaluator = (await deployWorkshop({ registry: ethers.ZeroAddress, semaphore }, poseidonT3)).voting;
  } else {
    evaluator = await ethers.getContractAt("EvaluatorVoting", requireEnv("EVALUATOR_VOTING_ADDRESS"));
  }
  const semaphore = await ethers.getContractAt(
    "@semaphore-protocol/contracts/Semaphore.sol:Semaphore",
    await evaluator.semaphore(),
  );

  const step = async (name: string, tx: Promise<any>) => {
    if (!local && (await ethers.provider.getBalance(student.address)) < ethers.parseEther("0.01")) {
      throw new Error("balance below 0.01 ETH, stopping");
    }
    const receipt = await (await tx).wait();
    console.log(`${name}: ${receipt.hash} (gas ${receipt.gasUsed})`);
    return receipt;
  };

  // Exercise 1: deploy and register
  const voting = await (await ethers.getContractFactory("contracts/voting/Voting.sol:Voting")).deploy(semaphore.target);
  const deployReceipt = await voting.deploymentTransaction()!.wait();
  console.log(`voting: ${voting.target} (gas ${deployReceipt!.gasUsed})`);
  await step("ex1 submitVoting", evaluator.submitVoting(voting.target));

  // Exercise 2: three identities join
  const identities = [new Identity(), new Identity(), new Identity()];
  for (const [i, identity] of identities.entries()) {
    console.log(`identity ${i}: ${identity.export()}`);
    await step(`join ${i}`, voting.join(identity.commitment));
  }
  await step("ex2 ex2_members", evaluator.ex2_members());

  const groupId = await voting.groupId();
  const ballotId = await voting.ballotId();
  const group = new Group(identities.map((identity) => identity.commitment));
  if (group.root !== (await semaphore.getMerkleTreeRoot(groupId))) throw new Error("off-chain root differs from on-chain root");

  // Exercises 3 and 4: same identity, same ballot, so same nullifier
  const vote = await generateProof(identities[0], group, 1, ballotId);
  await step("ex3 ex3_vote", evaluator.ex3_vote(vote));
  const doubleVote = await generateProof(identities[0], group, 0, ballotId);
  await step("ex4 ex4_doubleVote", evaluator.ex4_doubleVote(doubleVote));

  // Exercise 5: an identity that has not voted, proving for another ballot
  const wrongScope = await generateProof(identities[1], group, 1, ballotId + 1n);
  await step("ex5 ex5_wrongScope", evaluator.ex5_wrongScope(wrongScope));

  console.log(`tally: 0 -> ${await voting.tally(0)}, 1 -> ${await voting.tally(1)}`);
  const score = await (await ethers.getContractAt("TDERC20_PRIVACY", await evaluator.TDERC20())).balanceOf(student.address);
  console.log(`points: ${ethers.formatEther(score)}`);
}

// The prover keeps worker threads alive: exit explicitly once done.
main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
