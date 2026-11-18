// Part 5 runner: ERC-5564 stealth addresses with ethers' secp256k1 helpers.
//
//   STEP=selftest npx hardhat run scripts/stealth-solve.ts
//   STEP=register npx hardhat run --network sepolia scripts/stealth-solve.ts   (exercise 1)
//   STEP=request  npx hardhat run --network sepolia scripts/stealth-solve.ts   (exercise 2, ask the bot)
//   STEP=claim    npx hardhat run --network sepolia scripts/stealth-solve.ts   (exercise 2, scan and sign)
//   STEP=send     npx hardhat run --network sepolia scripts/stealth-solve.ts   (exercise 3)
//
// The stealth keys live in ~/.privacy101/stealth-keys.json, outside the repository.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ethers } from "hardhat";
import { requireEnv } from "./lib/env";
import { generateStealthAddress, recoverStealthPrivateKey } from "./lib/stealth";

const { SigningKey, keccak256, computeAddress, dataSlice, getBytes, hexlify, randomBytes, toBeHex } = ethers;

const SCHEME_ID = 1;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const INSTRUCTOR = "0x88B3a71021EC789A6CAEBc95be0A277F2462fFC0";
const KEY_FILE = path.join(os.homedir(), ".privacy101", "stealth-keys.json");
const LOG_RANGE = 10; // free RPC plans cap eth_getLogs at 10 blocks

interface Keys {
  spendingKey: string;
  viewingKey: string;
  requestBlock?: number;
}

function loadKeys(): Keys {
  if (fs.existsSync(KEY_FILE)) return JSON.parse(fs.readFileSync(KEY_FILE, "utf8"));
  const keys = { spendingKey: hexlify(randomBytes(32)), viewingKey: hexlify(randomBytes(32)) };
  fs.writeFileSync(KEY_FILE, JSON.stringify(keys), { mode: 0o600 });
  return keys;
}

function metaAddress(keys: Keys): string {
  const spend = SigningKey.computePublicKey(keys.spendingKey, true);
  const view = SigningKey.computePublicKey(keys.viewingKey, true);
  return ethers.concat([spend, view]);
}

/// s = keccak256(S.x || S.y) where S is the ECDH point, as a scalar mod n.
function sharedScalar(privateKey: string, publicKey: string): { s: bigint; viewTag: number } {
  const point = new SigningKey(privateKey).computeSharedSecret(publicKey); // 0x04 || x || y
  const hash = keccak256(dataSlice(point, 1));
  return { s: BigInt(hash) % N, viewTag: getBytes(hash)[0] };
}

/// Stealth address P = K_spend + s * G.
function stealthAddressFrom(spendPublicKey: string, s: bigint): string {
  return computeAddress(SigningKey.addPoints(spendPublicKey, SigningKey.computePublicKey(toBeHex(s, 32), true)));
}

/// Sender side: a fresh ephemeral key for the recipient's 66-byte meta-address.
function deriveForMeta(meta: string) {
  const spend = dataSlice(meta, 0, 33);
  const view = dataSlice(meta, 33, 66);
  const ephemeral = hexlify(randomBytes(32));
  const { s, viewTag } = sharedScalar(ephemeral, view);
  return {
    stealthAddress: stealthAddressFrom(spend, s),
    ephemeralPublicKey: SigningKey.computePublicKey(ephemeral, true),
    viewTag,
  };
}

/// Recipient side: the stealth private key if this announcement is ours, null otherwise.
function checkAnnouncement(keys: Keys, ephemeralPublicKey: string, metadata: string, stealthAddress: string) {
  try {
    const { s, viewTag } = sharedScalar(keys.viewingKey, ephemeralPublicKey);
    if (getBytes(metadata)[0] !== viewTag) return null;
    const spend = SigningKey.computePublicKey(keys.spendingKey, true);
    if (stealthAddressFrom(spend, s).toLowerCase() !== stealthAddress.toLowerCase()) return null;
    return toBeHex((BigInt(keys.spendingKey) + s) % N, 32);
  } catch {
    // Announcements are unauthenticated: an invalid point or empty metadata is someone else's garbage.
    return null;
  }
}

async function main() {
  const step = requireEnv("STEP");
  const keys = loadKeys();

  if (step === "selftest") {
    const meta = metaAddress(keys);
    const sent = deriveForMeta(meta);
    const metadata = ethers.concat([toBeHex(sent.viewTag, 1), INSTRUCTOR]);
    const key = checkAnnouncement(keys, sent.ephemeralPublicKey, metadata, sent.stealthAddress);
    if (!key || computeAddress(key) !== sent.stealthAddress) throw new Error("round trip failed");
    const other = { spendingKey: hexlify(randomBytes(32)), viewingKey: hexlify(randomBytes(32)) };
    if (checkAnnouncement(other, sent.ephemeralPublicKey, metadata, sent.stealthAddress)) throw new Error("matched a stranger");
    if (checkAnnouncement(keys, "0x02" + "00".repeat(32), metadata, sent.stealthAddress)) throw new Error("accepted garbage");
    // Same convention as the grader bot, in both directions.
    const bot = generateStealthAddress(meta);
    if (!checkAnnouncement(keys, bot.ephemeralPublicKey, bot.viewTag, bot.stealthAddress)) throw new Error("missed a bot payment");
    const recovered = recoverStealthPrivateKey(keys.spendingKey, keys.viewingKey, sent.ephemeralPublicKey, toBeHex(sent.viewTag, 1), sent.stealthAddress);
    if (recovered !== key) throw new Error("bot recovers another key");
    console.log(`selftest ok, meta-address st:eth:${meta}`);
    return;
  }

  const [student] = await ethers.getSigners();
  const registry = await ethers.getContractAt("IERC6538Registry", requireEnv("ERC6538_REGISTRY_ADDRESS"));
  const announcer = await ethers.getContractAt("IERC5564Announcer", requireEnv("ERC5564_ANNOUNCER_ADDRESS"));
  const evaluator = await ethers.getContractAt("EvaluatorStealth", requireEnv("EVALUATOR_STEALTH_ADDRESS"));
  const send = async (name: string, tx: Promise<any>) => {
    const receipt = await (await tx).wait();
    console.log(`${name}: ${receipt.hash}`);
    return receipt;
  };

  if (step === "register") {
    await send("registerKeys", registry.registerKeys(SCHEME_ID, metaAddress(keys)));
    await send("ex1_registered", evaluator.ex1_registered());
  } else if (step === "request") {
    const receipt = await send("ex2_requestPayment", evaluator.ex2_requestPayment());
    keys.requestBlock = receipt.blockNumber;
    fs.writeFileSync(KEY_FILE, JSON.stringify(keys), { mode: 0o600 });
  } else if (step === "claim") {
    if (keys.requestBlock === undefined) throw new Error("run STEP=request first");
    const latest = await ethers.provider.getBlockNumber();
    for (let from = keys.requestBlock; from <= latest; from += LOG_RANGE) {
      const events = await announcer.queryFilter(announcer.filters.Announcement(SCHEME_ID), from, Math.min(from + LOG_RANGE - 1, latest));
      for (const event of events) {
        const { stealthAddress, ephemeralPubKey, metadata } = (event as any).args;
        const key = checkAnnouncement(keys, ephemeralPubKey, metadata, stealthAddress);
        if (!key) continue;
        console.log(`found ${stealthAddress} in block ${event.blockNumber}`);
        const signature = await new ethers.Wallet(key).signMessage(await evaluator.claimMessage(student.address));
        await send("ex2_claim", evaluator.ex2_claim(signature));
        return;
      }
    }
    console.log(`no announcement for us between blocks ${keys.requestBlock} and ${latest}: the bot has not paid yet`);
  } else if (step === "send") {
    const meta = await registry.stealthMetaAddressOf(INSTRUCTOR, SCHEME_ID);
    const sent = deriveForMeta(meta);
    console.log(`instructor stealth address: ${sent.stealthAddress}`);
    await send("fund", student.sendTransaction({ to: sent.stealthAddress, value: ethers.parseEther("0.0001") }));
    const metadata = ethers.concat([toBeHex(sent.viewTag, 1), student.address]);
    await send("announce", announcer.announce(SCHEME_ID, sent.stealthAddress, sent.ephemeralPublicKey, metadata));
  } else {
    throw new Error(`unknown STEP ${step}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
