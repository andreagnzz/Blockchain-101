// Part 8 runner: deploys the verifiers and MiniPool, then plays steps 2 to 7
// and the bonus against EvaluatorPool.
//
// Local (free, deploys its own evaluator):
//   npx hardhat run scripts/pool-solve.ts
// Sepolia (set POOL_ADDRESS to skip the deployment and submitPool on a re-run):
//   npx hardhat run --network sepolia scripts/pool-solve.ts
import * as fs from "fs";
import { ethers, network } from "hardhat";
import { deployHonkVerifier, deployWorkshop, POSEIDON_T3 } from "./lib/deploy";
import { fromBlock, requireEnv } from "./lib/env";
import { compileCircuit, Prover } from "./lib/noir";
import { createNote, fetchCommitments, merklePath, Note, toBytes32, withdrawalInputs } from "./lib/pool";

const DENOMINATION = ethers.parseEther("0.001");
const local = network.name === "hardhat";
const startBlock = () => (local ? 0 : fromBlock());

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
    const receipt = await (await tx).wait();
    console.log(`${name}: ${receipt.hash} (gas ${receipt.gasUsed})`);
  };

  // Step 2: deploy and register
  let pool: any;
  if (process.env.POOL_ADDRESS) {
    pool = await ethers.getContractAt("MiniPool", process.env.POOL_ADDRESS);
  } else {
    const verifier = await deployHonkVerifier("contracts/Verifier.sol");
    const associationVerifier = await deployHonkVerifier("contracts/AssociationVerifier.sol");
    console.log(`verifier: ${verifier.target}\nassociation verifier: ${associationVerifier.target}`);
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
  const deposit = (label: string, note: Note) =>
    step(label, evaluator.ex3_deposit(toBytes32(note.commitment), { value: DENOMINATION }));

  // Rebuilds the pool tree from the Deposit events; an RPC node can lag behind the last block.
  const poolPath = async (note: Note) => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const leaves = await fetchCommitments(pool, startBlock());
      const index = leaves.indexOf(note.commitment);
      if (index !== -1) {
        const path = merklePath(leaves, index);
        if (await pool.isKnownRoot(toBytes32(path.root))) return path;
      }
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    throw new Error("deposit not visible in the pool events");
  };
  const prove = async (note: Note, relayer = ethers.ZeroAddress, fee = 0n) => {
    const path = await poolPath(note);
    const { proof } = await prover.prove(withdrawalInputs(note, path, recipient, relayer, fee));
    return { proof, root: toBytes32(path.root), nullifierHash: toBytes32(note.nullifierHash) };
  };

  // Steps 3 and 4: deposit, then a full withdrawal
  const noteA = newNote();
  await deposit("step 3 ex3_deposit", noteA);
  const a = await prove(noteA);
  await step("step 4 ex4_withdraw", evaluator.ex4_withdraw(a.proof, a.root, a.nullifierHash));

  // Steps 5 and 6: a proof made now is submitted with an unknown root, then after another deposit
  const noteB = newNote();
  await deposit("deposit B", noteB);
  const b = await prove(noteB);
  await step("step 5 ex5_unknownRoot", evaluator.ex5_unknownRoot(b.proof, b.nullifierHash));
  const noteC = newNote();
  await deposit("deposit C", noteC);
  await step("step 6 ex6_staleRoot", evaluator.ex6_staleRoot(b.proof, b.root, b.nullifierHash));

  // Step 7: relayer
  const fee: bigint = await evaluator.RELAYER_FEE();
  const c = await prove(noteC, evaluator.target as string, fee);
  await step("step 7 ex7_relay", evaluator.ex7_relay(c.proof, c.root, c.nullifierHash));
  await prover.destroy();

  // Bonus: association set
  const noteD = newNote();
  await deposit("deposit D", noteD);
  await step("bonus requestApproval", evaluator.requestApproval(toBytes32(noteD.commitment)));
  const approved = await evaluator.queryFilter(evaluator.filters.CommitmentApproved(), startBlock());
  const approvedLeaves: bigint[] = [];
  for (const event of approved) approvedLeaves[Number(event.args.leafIndex)] = BigInt(event.args.commitment);
  const association = merklePath(approvedLeaves, approvedLeaves.indexOf(noteD.commitment));

  const d = await poolPath(noteD);
  const bonusProver = await Prover.create(await compileCircuit("circuits/minipool_association"));
  const { proof } = await bonusProver.prove({
    ...withdrawalInputs(noteD, d, recipient, ethers.ZeroAddress, 0n),
    association_siblings: association.siblings.map((s) => s.toString()),
    association_index: association.index.toString(),
    association_root: association.root.toString(),
  });
  await bonusProver.destroy();
  await step(
    "bonus bonus_association",
    evaluator.bonus_association(proof, toBytes32(d.root), toBytes32(association.root), toBytes32(noteD.nullifierHash)),
  );

  const score = await (await ethers.getContractAt("TDERC20_PRIVACY", await evaluator.TDERC20())).balanceOf(student.address);
  console.log(`points: ${score}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
