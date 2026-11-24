/**
 * Independent check of a license, without the web app: reads the contract
 * directly through every configured endpoint and prints what each reports.
 *
 *   bun run inspect                      list all licenses
 *   bun run inspect <uuid or label>      one license, compared across endpoints
 *
 * Endpoints: RPC_URLS (comma-separated), RPC_URL, RPC_URL_2, RPC_URL_3; on
 * Sepolia a public endpoint is added as one more opinion. Reads fail over to
 * the next endpoint, so one endpoint being down does not stop the check.
 *
 * Options:
 *   --names <file>     JSON object of names to addresses, e.g. {"Alice": "0x…"},
 *                      printed next to addresses. ISSUER, ALICE, BOB and
 *                      CHARLIE in the environment do the same.
 *   --address <0x…>    the contract to read, instead of the one recorded in
 *                      deployments/<chainId>.json.
 */
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  type Address,
  BaseError,
  type Chain,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  type Hex,
  type PublicClient,
  createPublicClient,
  getAddress,
  http,
  isAddress,
  zeroAddress,
} from "viem";
import {
  type Deployment,
  PUBLIC_SEPOLIA_RPC,
  SUPPORTED_CHAINS,
  assetIdToUuid,
  assetRegistryAbi as abi,
  rpcUrlsFromEnv,
  uuidToAssetId,
} from "../src/index.ts";
import { supportedChain } from "./env.ts";

const STATUS = ["NONE", "ACTIVE", "REDEEMED"] as const;
const OPERATION = ["ISSUE", "TRANSFER", "REDEEM"] as const;

const { values: options, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: { names: { type: "string" }, address: { type: "string" } },
});
const query = positionals[0]?.trim() ?? "";

// ---------------------------------------------------------------- helpers

/** The first line of an error, without viem's long explanations. */
function describe(error: unknown): string {
  if (error instanceof BaseError) return error.shortMessage;
  return (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
}

/** The name of the contract error a call reverted with, if it did. */
function contractError(error: unknown): string | null {
  if (!(error instanceof BaseError)) return null;
  const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
  return revert instanceof ContractFunctionRevertedError ? (revert.data?.errorName ?? "reverted") : null;
}

function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

// ---------------------------------------------------------------- names

const names = new Map<string, string>();
function addName(name: string, address: string, source: string) {
  if (!isAddress(address)) throw new Error(`${source}: "${address}" is not an address.`);
  names.set(getAddress(address), name);
}
for (const [variable, name] of [
  ["ISSUER", "Issuer"],
  ["ALICE", "Alice"],
  ["BOB", "Bob"],
  ["CHARLIE", "Charlie"],
] as const) {
  const value = process.env[variable]?.trim();
  if (value) addName(name, value, variable);
}
if (options.names) {
  const file = JSON.parse(readFileSync(options.names, "utf8")) as Record<string, string>;
  for (const [name, address] of Object.entries(file)) addName(name, address, options.names);
}

function who(address: Address): string {
  if (address === zeroAddress) return "-";
  const name = names.get(getAddress(address));
  return name ? `${name} (${address})` : address;
}

// ---------------------------------------------------------------- endpoints

type Endpoint = { name: string; client: PublicClient };

const configured = rpcUrlsFromEnv(process.env);
if (configured.length === 0) {
  throw new Error("RPC_URL is not set. Copy .env.example to .env and fill it in.");
}

const isLocalUrl = (url: string) => {
  try {
    const h = new URL(url).hostname;
    return h === "127.0.0.1" || h === "localhost" || h === "::1";
  } catch {
    return false;
  }
};

// Include the public Sepolia fallback during bootstrap when all configured URLs are
// remote, so a dead sole Sepolia RPC_URL still reaches the backup endpoint.
const bootstrap = [...configured];
if (!configured.some(isLocalUrl) && !bootstrap.includes(PUBLIC_SEPOLIA_RPC)) {
  bootstrap.push(PUBLIC_SEPOLIA_RPC);
}

/** Find the chain from the first endpoint that answers; drop endpoints on another chain. */
async function detect(urls: string[]): Promise<{ chain: Chain; live: string[]; down: string[] }> {
  const answers = await Promise.all(
    urls.map(async (url) => {
      try {
        const chainId = await createPublicClient({ transport: http(url, { retryCount: 0, timeout: 15_000 }) }).getChainId();
        return { url, chainId };
      } catch (error) {
        console.log(`Endpoint ${host(url)} is not reachable: ${describe(error)}`);
        return { url, chainId: null };
      }
    }),
  );
  const reachable = answers.filter((a) => a.chainId !== null);
  if (reachable.length === 0) throw new Error("No configured endpoint is reachable.");
  // The first endpoint on a supported chain decides; if none is, say why for the first.
  const first = reachable.find((a) => SUPPORTED_CHAINS.some((c) => c.id === a.chainId)) ?? reachable[0]!;
  const chain = supportedChain(first.chainId as number, host(first.url));
  for (const a of answers) {
    if (a.chainId !== null && a.chainId !== chain.id) {
      console.log(`Endpoint ${host(a.url)} serves chain ${a.chainId}, not ${chain.id}; it is skipped.`);
    }
  }
  return {
    chain,
    live: answers.filter((a) => a.chainId === chain.id).map((a) => a.url),
    down: answers.filter((a) => a.chainId === null).map((a) => a.url),
  };
}

const { chain, live, down } = await detect(bootstrap);
// Endpoints that were down at start stay in the list, last: they get another chance on every read.
const urls = [...live, ...down];
if (chain.id === 11155111 && !urls.includes(PUBLIC_SEPOLIA_RPC)) urls.push(PUBLIC_SEPOLIA_RPC);
const endpoints: Endpoint[] = urls.map((url) => ({
  name: host(url),
  client: createPublicClient({ chain, transport: http(url, { retryCount: 1, timeout: 15_000 }) }),
}));

/**
 * Run `fn` on the first endpoint that answers. A revert from the contract is
 * an answer and is returned as an error; anything else moves on to the next.
 */
async function firstAnswer<T>(what: string, fn: (client: PublicClient) => Promise<T>): Promise<{ value: T; via: string }> {
  const problems: string[] = [];
  for (const { name, client } of endpoints) {
    try {
      return { value: await fn(client), via: name };
    } catch (error) {
      if (contractError(error)) throw error;
      problems.push(`${name}: ${describe(error)}`);
    }
  }
  throw new Error(`Could not read ${what} from any endpoint (${problems.join("; ")}).`);
}

// ---------------------------------------------------------------- contract

function deployment(): { address: Address; blockNumber: bigint } {
  if (options.address) {
    if (!isAddress(options.address)) throw new Error(`--address "${options.address}" is not an address.`);
    return { address: getAddress(options.address), blockNumber: 0n };
  }
  const file = new URL(`../deployments/${chain.id}.json`, import.meta.url);
  if (!existsSync(file)) throw new Error(`No contract is recorded for ${chain.name}. Run: bun run deploy`);
  const recorded = JSON.parse(readFileSync(file, "utf8")) as Deployment;
  names.set(getAddress(recorded.issuer), names.get(getAddress(recorded.issuer)) ?? "Issuer");
  return { address: getAddress(recorded.address), blockNumber: BigInt(recorded.blockNumber) };
}
const contract = deployment();
const address = contract.address;

console.log(`Chain:     ${chain.name} (${chain.id})`);
console.log(`Contract:  ${address}`);
console.log(`Endpoints: ${endpoints.map((e) => e.name).join(", ")}`);

if (!query) {
  const { value: [ids, assets], via } = await firstAnswer("the licenses", (c) =>
    c.readContract({ address, abi, functionName: "getAllAssets" }),
  );
  console.log(`\n${ids.length} license(s), read through ${via}:`);
  ids.forEach((id, i) => {
    const asset = assets[i];
    if (asset) console.log(`  ${asset.label.padEnd(10)} ${assetIdToUuid(id)}  ${STATUS[asset.status]?.padEnd(8)}  owner ${who(asset.owner)}`);
  });
  process.exit(0);
}

/** The asset id the query names: a UUID directly, a label only if exactly one license has it. */
async function resolve(text: string): Promise<Hex> {
  try {
    return uuidToAssetId(text);
  } catch {
    // Not a UUID: look the label up.
  }
  const { value: [ids, assets] } = await firstAnswer("the licenses", (c) =>
    c.readContract({ address, abi, functionName: "getAllAssets" }),
  );
  const matches = ids.filter((_id, i) => assets[i]?.label === text);
  if (matches.length === 1) return matches[0] as Hex;
  if (matches.length === 0) fail(`No license has the label "${text}".`);
  fail(
    `${matches.length} licenses have the label "${text}"; give the UUID instead:\n` +
      matches.map((id) => `  ${assetIdToUuid(id)}`).join("\n"),
  );
}

function fail(message: string): never {
  console.error(`\n${message}`);
  process.exit(1);
}

const assetId = await resolve(query);
let header: { owner: Address; status: number; label: string; via: string };
try {
  const [{ value: owner, via }, { value: asset }] = await Promise.all([
    firstAnswer("the owner", (c) => c.readContract({ address, abi, functionName: "ownerOf", args: [assetId] })),
    firstAnswer("the license", (c) => c.readContract({ address, abi, functionName: "getAsset", args: [assetId] })),
  ]);
  header = { owner, status: asset.status, label: asset.label, via };
} catch (error) {
  if (contractError(error) === "AssetNotFound") fail(`No license with UUID ${assetIdToUuid(assetId)}.`);
  throw error;
}
console.log(`License:   ${header.label} (${assetIdToUuid(assetId)})`);
console.log(`Owner:     ${who(header.owner)}, status ${STATUS[header.status]} (via ${header.via})`);

// ---------------------------------------------------------------- per endpoint

type State = { owner: Address; status: number } | "not issued" | "not deployed";
type Reading = { number: bigint; hash: Hex; state: State } | { error: string };

/** The asset at one block, telling "not there yet" apart from a failed read. */
async function stateAt(client: PublicClient, blockNumber: bigint): Promise<State> {
  if (blockNumber < contract.blockNumber) return "not deployed";
  try {
    const asset = await client.readContract({ address, abi, functionName: "getAsset", args: [assetId], blockNumber });
    return { owner: asset.owner, status: asset.status };
  } catch (error) {
    if (contractError(error) === "AssetNotFound") return "not issued";
    // No code at this address at that block: the contract is newer than it.
    if (error instanceof BaseError && error.walk((e) => e instanceof ContractFunctionZeroDataError)) {
      return "not deployed";
    }
    throw error;
  }
}

async function reading(fn: () => Promise<{ number: bigint | null; hash: Hex | null }>, client: PublicClient): Promise<Reading> {
  try {
    const block = await fn();
    if (block.number === null || block.hash === null) return { error: "the endpoint returned a pending block" };
    return { number: block.number, hash: block.hash, state: await stateAt(client, block.number) };
  } catch (error) {
    return { error: describe(error) };
  }
}

const showState = (s: State) =>
  typeof s === "string"
    ? s === "not issued"
      ? "the license is not issued yet at this block"
      : "the contract is not deployed yet at this block"
    : `owner ${who(s.owner)}, status ${STATUS[s.status]}`;
const key = (s: State) => (typeof s === "string" ? s : `${getAddress(s.owner)}|${s.status}`);
const showReading = (label: string, r: Reading) =>
  "error" in r ? `  ${label}: could not be read: ${r.error}` : `  ${label} ${r.number} (${r.hash}): ${showState(r.state)}`;

const views = await Promise.all(
  endpoints.map(async ({ name, client }) => ({
    name,
    client,
    latest: await reading(() => client.getBlock({ blockTag: "latest" }), client),
    finalized: await reading(() => client.getBlock({ blockTag: "finalized" }), client),
  })),
);

for (const view of views) {
  console.log(`\nEndpoint ${view.name}`);
  console.log(showReading("newest block", view.latest));
  console.log(showReading("final block ", view.finalized));
}

// ---------------------------------------------------------------- verdicts

console.log("\nVerdict");
const latest = views.flatMap((v) => ("error" in v.latest ? [] : [v.latest]));
if (latest.length < 2) {
  console.log(`  Latest:    only ${latest.length} endpoint(s) answered; nothing to compare.`);
} else {
  const agree = new Set(latest.map((r) => key(r.state))).size === 1;
  const heights = latest.map((r) => r.number).join(", ");
  console.log(
    agree
      ? `  Latest:    all ${latest.length} endpoints report the same owner and status (newest blocks ${heights}).`
      : `  Latest:    endpoints DISAGREE (newest blocks ${heights}; they may simply be at different heights).`,
  );
}

const finalized = views.flatMap((v) => ("error" in v.finalized ? [] : [{ ...v, final: v.finalized }]));
if (finalized.length < 2) {
  console.log(`  Finalized: only ${finalized.length} endpoint(s) reported a final block; nothing to compare.`);
} else {
  // Endpoints may be at different final heights; compare them at one both have.
  const shared = finalized.reduce((min, v) => (v.final.number < min ? v.final.number : min), finalized[0]!.final.number);
  const atShared = await Promise.all(
    finalized.map(async (v) => ({ name: v.name, reading: await reading(() => v.client.getBlock({ blockNumber: shared }), v.client) })),
  );
  const answered = atShared.flatMap((a) => ("error" in a.reading ? [] : [{ name: a.name, ...a.reading }]));
  for (const a of atShared) {
    if ("error" in a.reading) console.log(`  Finalized: ${a.name} could not be read at block ${shared}: ${a.reading.error}`);
  }
  if (answered.length < 2) {
    console.log(`  Finalized: fewer than 2 endpoints could be read at block ${shared}; nothing to compare.`);
  } else {
    const sameHash = new Set(answered.map((a) => a.hash)).size === 1;
    const sameState = new Set(answered.map((a) => key(a.state))).size === 1;
    if (sameHash && sameState) {
      console.log(
        `  Finalized: all ${answered.length} endpoints agree at block ${shared} (${answered[0]!.hash}): ${showState(answered[0]!.state)}.`,
      );
    } else {
      console.log(`  Finalized: endpoints DISAGREE at block ${shared}:`);
      for (const a of answered) console.log(`    ${a.name}: hash ${a.hash}, ${showState(a.state)}`);
    }
  }
}

// ---------------------------------------------------------------- history

const { value: history, via } = await firstAnswer("the history", (c) =>
  c.readContract({ address, abi, functionName: "getHistory", args: [assetId] }),
);
console.log(`\nHistory (via ${via})`);
for (const op of history) {
  const time = new Date(Number(op.timestamp) * 1000).toISOString();
  console.log(
    `  #${op.opId} ${(OPERATION[op.opType] ?? "?").padEnd(8)} ${assetIdToUuid(op.assetId)}  ${time}  from ${who(op.from)} to ${who(op.to)}`,
  );
}
