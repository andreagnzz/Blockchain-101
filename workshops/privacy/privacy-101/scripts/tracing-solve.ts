// Part 1 analysis: rebuilds every ETH movement of the scenario window from the
// Transfer logs that Sepolia emits for each ETH transfer (internal ones
// included), then applies the five heuristics. Read-only: it prints the
// candidates, answers are submitted separately.
//
//   FROM=12118424 TO=12118700 npx hardhat run --network sepolia scripts/tracing-solve.ts
import { ethers } from "hardhat";
import { requireEnv } from "./lib/env";

const SYSTEM = "0xfffffffffffffffffffffffffffffffffffffffe";
const TRANSFER = ethers.id("Transfer(address,address,uint256)");
const LOG_RANGE = 10; // free RPC plans cap eth_getLogs at 10 blocks

interface Move {
  from: string;
  to: string;
  value: bigint;
  block: number;
  index: number;
  tx: string;
}

const topicToAddress = (topic: string) => ethers.getAddress(ethers.dataSlice(topic, 12));
const short = (a: string) => a.slice(0, 10);

async function main() {
  const [student] = await ethers.getSigners();
  const evaluator = await ethers.getContractAt("EvaluatorTracing", requireEnv("EVALUATOR_TRACING_ADDRESS"));
  const naive = ethers.getAddress(requireEnv("NAIVE_MIXER_ADDRESS"));
  const timing = ethers.getAddress(requireEnv("TIMING_MIXER_ADDRESS"));
  const crowd = ethers.getAddress(requireEnv("CROWD_MIXER_ADDRESS"));
  const from = Number(requireEnv("FROM"));
  const to = Number(requireEnv("TO"));

  const moves: Move[] = [];
  for (let start = from; start <= to; start += LOG_RANGE) {
    const logs = await ethers.provider.getLogs({
      address: SYSTEM,
      topics: [TRANSFER],
      fromBlock: start,
      toBlock: Math.min(start + LOG_RANGE - 1, to),
    });
    for (const log of logs) {
      moves.push({
        from: topicToAddress(log.topics[1]),
        to: topicToAddress(log.topics[2]),
        value: BigInt(log.data),
        block: log.blockNumber,
        index: log.index,
        tx: log.transactionHash,
      });
    }
  }
  console.log(`${moves.length} ETH transfers in blocks ${from}..${to}`);
  const into = (a: string) => moves.filter((m) => m.to === a);
  const outOf = (a: string) => moves.filter((m) => m.from === a);
  const challenge = async (id: number) => evaluator.getChallenge(id, student.address);
  const print = (m: Move) =>
    `${short(m.from)} -> ${short(m.to)} ${ethers.formatEther(m.value)} ETH @${m.block} (${m.from} -> ${m.to})`;

  // Exercise 1: who sent the burner its first ETH
  const burner = topicToAddress(await challenge(1));
  console.log(`\n[ex1] burner ${burner}, incoming:`);
  into(burner).forEach((m) => console.log("  " + print(m)));

  // Exercise 2: deposit into NaiveMixer with the same amount as the payout
  const tx2 = await challenge(2);
  const paid2 = moves.find((m) => m.tx === tx2 && m.from === naive)!;
  console.log(`\n[ex2] payout ${print(paid2)}\n  deposits of that amount:`);
  into(naive)
    .filter((m) => m.value === paid2.value)
    .forEach((m) => console.log("  " + print(m)));

  // Exercise 3: deposits still unpaid right before the payout (one in, one out)
  const tx3 = await challenge(3);
  const paid3 = moves.find((m) => m.tx === tx3 && m.from === timing)!;
  console.log(`\n[ex3] payout ${print(paid3)}\n  timing mixer history:`);
  [...into(timing), ...outOf(timing)]
    .sort((a, b) => a.block - b.block || a.index - b.index)
    .forEach((m) => console.log(`  ${m.to === timing ? "IN " : "OUT"} ${print(m)}`));

  // Exercise 4: who gave gas money to the fresh recipient
  const tx4 = await challenge(4);
  const paid4 = moves.find((m) => m.tx === tx4 && m.from === crowd)!;
  console.log(`\n[ex4] payout ${print(paid4)}\n  everything the recipient received / sent:`);
  [...into(paid4.to), ...outOf(paid4.to)].forEach((m) => console.log("  " + print(m)));
  console.log("  crowd mixer depositors:", [...new Set(into(crowd).map((m) => m.from))].map(short).join(" "));

  // Exercise 5: where the five recipients send their funds
  const tx5 = await challenge(5);
  console.log(`\n[ex5] batch payout ${tx5}, recipients and what they do next:`);
  for (const m of moves.filter((x) => x.tx === tx5 && x.from === crowd)) {
    console.log(`  recipient ${m.to}`);
    outOf(m.to).forEach((o) => console.log("    " + print(o)));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
