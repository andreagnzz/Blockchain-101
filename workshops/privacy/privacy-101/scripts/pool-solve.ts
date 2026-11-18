// Part 8 runner: deploys the verifiers and MiniPool, then plays steps 2 to 7
// and the bonus against EvaluatorPool.
//
// Local (free, deploys its own evaluator):
//   npx hardhat run scripts/pool-solve.ts
// Sepolia (set VERIFIER_ADDRESS and ASSOCIATION_VERIFIER_ADDRESS to reuse verifiers
// after a failed run, or POOL_ADDRESS to skip the deployment and submitPool):
//   npx hardhat run --network sepolia scripts/pool-solve.ts
//
// Every proof is made for the newest leaf of a tree, right after its insertion.
// Its Merkle path is read from the tree's state (filledSubtrees) instead of
// replaying Deposit events: free RPC plans cap eth_getLogs at a few blocks.
import * as fs from "fs";
import { ethers, network } from "hardhat";
import { poseidon2 } from "poseidon-lite";
import { deployHonkVerifier, deployWorkshop, POSEIDON_T3 } from "./lib/deploy";
import { requireEnv } from "./lib/env";
import { compileCircuit, Prover } from "./lib/noir";
import { createNote, LEVELS, MerklePath, Note, toBytes32, withdrawalInputs, zeroHashes } from "./lib/pool";

const DENOMINATION = ethers.parseEther("0.001");
const local = network.name === "hardhat";

/// Merkle path of the newest leaf of `tree` (a contract inheriting
/// IncrementalMerkleTree) at `blockTag`, checked against its root.
async function newestLeafPath(tree: any, leaf: bigint, blockTag: number): Promise<MerklePath> {
  for (let attempt = 0; ; attempt++) {
    try {
      const index = Number(await tree.nextIndex({ blockTag })) - 1;
      const zeros = zeroHashes();
      const siblings: bigint[] = [];
      let node = leaf;
      for (let i = 0; i < LEVELS; i++) {
        // A right child's left sibling is the last filled subtree; a left child's right sibling is still empty.
        const isRight = ((index >> i) & 1) === 1;
        const sibling = isRight ? BigInt(await tree.filledSubtrees(i, { blockTag })) : zeros[i];
        siblings.push(sibling);
        node = isRight ? poseidon2([sibling, node]) : poseidon2([node, sibling]);
      }
      if (toBytes32(node) !== (await tree.currentRoot({ blockTag }))) {
        throw new Error(`leaf is not the newest one of ${tree.target} at block ${blockTag}`);
      }
      return { root: node, siblings, index };
    } catch (error: any) {
      // A load-balanced RPC can answer from a node that has not seen blockTag yet.
      if (attempt >= 10 || error.message.startsWith("leaf is not")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}

async function main() {
  const [student] = await ethers.getSigners();
  let evaluator: any;
  let poseidon: string;
  if (local) {
    const w = await deployWorkshop({ registry: ethers.ZeroAddress, semaphore: ethers.ZeroAddress });
    evaluator = w.pool;
    poseidon = w.poseidonT3;
  } else {
    evaluator = await ethers.getContractAt("EvaluatorPool", requireEnv("EVALUATOR_POOL_ADDRESS"));
    poseidon = requireEnv("POSEIDON_T3_ADDRESS");
  }
  const recipient: string = await evaluator.recipientOf(student.address);

  const step = async (name: string, tx: Promise<any>) => {
    if (!local && (await ethers.provider.getBalance(student.address)) < ethers.parseEther("0.03")) {
      throw new Error("balance below 0.03 ETH, stopping");
    }
    const receipt = await (await tx).wait();
    console.log(`${name}: ${receipt.hash} (gas ${receipt.gasUsed})`);
    return receipt;
  };

  // Step 2: deploy and register
  let pool: any;
  if (process.env.POOL_ADDRESS) {
    pool = await ethers.getContractAt("MiniPool", process.env.POOL_ADDRESS);
  } else {
    const verifier = process.env.VERIFIER_ADDRESS
      ? { target: process.env.VERIFIER_ADDRESS }
      : await deployHonkVerifier("contracts/Verifier.sol");
    console.log(`verifier: ${verifier.target}`);
    const associationVerifier = process.env.ASSOCIATION_VERIFIER_ADDRESS
      ? { target: process.env.ASSOCIATION_VERIFIER_ADDRESS }
      : await deployHonkVerifier("contracts/AssociationVerifier.sol");
    console.log(`association verifier: ${associationVerifier.target}`);
    const MiniPool = await ethers.getContractFactory("MiniPool", { libraries: { [POSEIDON_T3]: poseidon } });
    pool = await MiniPool.deploy(verifier.target, associationVerifier.target, evaluator.target);
    await pool.waitForDeployment();
    console.log(`pool: ${pool.target}`);
    await step("step 2 submitPool", evaluator.submitPool(pool.target));
  }

  const prover = await Prover.create(await compileCircuit("circuits/minipool"));

  const newNote = (): Note => {
    const note = createNote();
    const commitment = toBytes32(note.commitment);
    fs.mkdirSync("notes", { recursive: true });
    fs.writeFileSync(
      `notes/${commitment}.json`,
      JSON.stringify({ nullifier: note.nullifier.toString(), secret: note.secret.toString(), commitment }),
    );
    return note;
  };
  // Deposits a fresh note and returns it with its Merkle path in the pool.
  const deposit = async (label: string) => {
    const note = newNote();
    const receipt = await step(label, evaluator.ex3_deposit(toBytes32(note.commitment), { value: DENOMINATION }));
    return { note, path: await newestLeafPath(pool, note.commitment, receipt.blockNumber) };
  };
  const prove = async (note: Note, path: MerklePath, relayer = ethers.ZeroAddress, fee = 0n) => {
    const { proof } = await prover.prove(withdrawalInputs(note, path, recipient, relayer, fee));
    return { proof, root: toBytes32(path.root), nullifierHash: toBytes32(note.nullifierHash) };
  };

  // Steps 3 and 4: deposit, then a full withdrawal
  const depositA = await deposit("step 3 ex3_deposit");
  const a = await prove(depositA.note, depositA.path);
  await step("step 4 ex4_withdraw", evaluator.ex4_withdraw(a.proof, a.root, a.nullifierHash));

  // Steps 5 and 6: a proof made now is submitted with an unknown root, then after another deposit
  const depositB = await deposit("deposit B");
  const b = await prove(depositB.note, depositB.path);
  await step("step 5 ex5_unknownRoot", evaluator.ex5_unknownRoot(b.proof, b.nullifierHash));
  const depositC = await deposit("deposit C");
  await step("step 6 ex6_staleRoot", evaluator.ex6_staleRoot(b.proof, b.root, b.nullifierHash));

  // Step 7: relayer
  const fee: bigint = await evaluator.RELAYER_FEE();
  const c = await prove(depositC.note, depositC.path, evaluator.target as string, fee);
  await step("step 7 ex7_relay", evaluator.ex7_relay(c.proof, c.root, c.nullifierHash));
  await prover.destroy();

  // Bonus: association set
  const depositD = await deposit("deposit D");
  const approval = await step("bonus requestApproval", evaluator.requestApproval(toBytes32(depositD.note.commitment)));
  const association = await newestLeafPath(evaluator, depositD.note.commitment, approval.blockNumber);

  const bonusProver = await Prover.create(await compileCircuit("circuits/minipool_association"));
  const { proof } = await bonusProver.prove({
    ...withdrawalInputs(depositD.note, depositD.path, recipient, ethers.ZeroAddress, 0n),
    association_siblings: association.siblings.map((s) => s.toString()),
    association_index: association.index.toString(),
    association_root: association.root.toString(),
  });
  await bonusProver.destroy();
  await step(
    "bonus bonus_association",
    evaluator.bonus_association(
      proof,
      toBytes32(depositD.path.root),
      toBytes32(association.root),
      toBytes32(depositD.note.nullifierHash),
    ),
  );

  const score = await (await ethers.getContractAt("TDERC20_PRIVACY", await evaluator.TDERC20())).balanceOf(student.address);
  console.log(`points: ${ethers.formatEther(score)}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
