/**
 * Independent check of an asset, without the web app: reads the contract
 * directly through each endpoint and prints what every one of them reports.
 *
 *   bun run inspect <uuid or label>
 *   bun run inspect            (lists all licenses)
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Address, type Hex, createPublicClient, http, zeroAddress } from "viem";
import { assetRegistryAbi as abi } from "../src/index.ts";
import { detectChain, requireEnv } from "./env.ts";

const STATUS = ["NONE", "ACTIVE", "REDEEMED"];
const OPERATION = ["ISSUE", "TRANSFER", "REDEEM"];
const PUBLIC_SEPOLIA = "https://ethereum-sepolia-rpc.publicnode.com";

const toUuid = (id: Hex) => {
  const h = id.slice(2);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
const host = (url: string) => new URL(url).host;
const party = (a: Address) => (a === zeroAddress ? "-" : a);

const primary = requireEnv("RPC_URL");
const chain = await detectChain(primary);
const second = process.env.RPC_URL_2?.trim() || (chain.id === 11155111 ? PUBLIC_SEPOLIA : "");
const urls = [...new Set([primary, second].filter(Boolean))];

const deploymentFile = join(dirname(fileURLToPath(import.meta.url)), "..", "deployments", `${chain.id}.json`);
const address = (JSON.parse(readFileSync(deploymentFile, "utf8")) as { address: Address }).address;
const clients = urls.map((url) => ({
  name: host(url),
  client: createPublicClient({ chain, transport: http(url, { retryCount: 1, timeout: 15_000 }) }),
}));
const first = clients[0];
if (!first) throw new Error("No endpoint configured.");

console.log(`Chain:    ${chain.name} (${chain.id})`);
console.log(`Contract: ${address}`);

const [ids, assets] = await first.client.readContract({ address, abi, functionName: "getAllAssets" });
const query = process.argv[2]?.trim();

if (!query) {
  console.log(`\n${ids.length} license(s), read through ${first.name}:`);
  ids.forEach((id, i) => {
    const asset = assets[i];
    if (asset) console.log(`  ${asset.label.padEnd(8)} ${toUuid(id)}  owner ${asset.owner}  ${STATUS[asset.status]}`);
  });
  process.exit(0);
}

const wanted = query.toLowerCase().replaceAll("-", "").replace(/^0x/, "");
const index = ids.findIndex((id, i) => id.slice(2) === wanted || assets[i]?.label === query);
const assetId = ids[index];
if (!assetId) {
  console.error(`\nNo license with UUID or label "${query}".`);
  process.exit(1);
}
console.log(`License:  ${assets[index]?.label} (${toUuid(assetId)})`);

const answers: string[] = [];
for (const { name, client } of clients) {
  console.log(`\nEndpoint ${name}`);
  try {
    const latest = await client.getBlockNumber({ cacheTime: 0 });
    const now = await client.readContract({ address, abi, functionName: "getAsset", args: [assetId], blockNumber: latest });
    console.log(`  newest block ${latest}: owner ${now.owner}, status ${STATUS[now.status]}`);
    answers.push(`${now.owner}|${now.status}`);

    const final = await client.getBlock({ blockTag: "finalized" });
    try {
      const then = await client.readContract({ address, abi, functionName: "getAsset", args: [assetId], blockNumber: final.number });
      console.log(`  final block  ${final.number} (${final.hash}): owner ${then.owner}, status ${STATUS[then.status]}`);
    } catch {
      console.log(`  final block  ${final.number} (${final.hash}): the license is newer than this block`);
    }
  } catch (error) {
    console.log(`  could not be read: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
  }
}

console.log("\nHistory");
const history = await first.client.readContract({ address, abi, functionName: "getHistory", args: [assetId] });
for (const op of history) {
  console.log(`  #${op.opId} ${(OPERATION[op.opType] ?? "?").padEnd(8)} from ${party(op.from)} to ${party(op.to)}`);
}

if (answers.length > 1) {
  console.log(new Set(answers).size === 1 ? "\nAll endpoints agree." : "\nEndpoints DISAGREE.");
}
