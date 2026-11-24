/**
 * Everything the app does on the chain: reading asset state, signing
 * operations locally and sending them through one or more endpoints.
 *
 * This module holds no state of its own and does not touch the browser, so it
 * can be tested directly against a chain.
 */
import {
  AssetStatus,
  OperationType,
  assetIdToUuid,
  assetRegistryAbi,
  uuidToAssetId,
} from "@blockchain-course/contracts";
import {
  type Address,
  BaseError,
  type Chain,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  type Hex,
  HttpRequestError,
  InternalRpcError,
  LimitExceededRpcError,
  type PublicClient,
  ResourceUnavailableRpcError,
  TimeoutError,
  TransactionReceiptNotFoundError,
  type TransactionSerialized,
  UnknownRpcError,
  createPublicClient,
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  getContractError,
  http,
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
  serializeTransaction,
  zeroAddress,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { hardhat } from "viem/chains";

export { assetIdToUuid, uuidToAssetId };

// ---------------------------------------------------------------- types

/** A server used to reach the chain. */
export type Endpoint = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
};

/** Where the contract lives. */
export type Registry = { chain: Chain; address: Address };

export type AssetStatusName = "ACTIVE" | "REDEEMED";

export type Asset = { id: Hex; owner: Address; status: AssetStatusName; label: string };

export type HistoryEntry = {
  opId: bigint;
  type: "ISSUE" | "TRANSFER" | "REDEEM";
  assetId: Hex;
  from: Address | null;
  to: Address | null;
  timestamp: number;
};

export type Operation =
  | { kind: "issue"; assetId: Hex; to: Address; label: string }
  | { kind: "transfer"; assetId: Hex; to: Address }
  | { kind: "redeem"; assetId: Hex };

/**
 * A transaction that is ready to be sent, kept as the exact bytes that go to
 * the chain. `signer` and `hash` are null for a transaction with no signature.
 */
export type PreparedTransaction = {
  raw: Hex;
  hash: Hex | null;
  signer: Address | null;
  /** The account the operation is sent on behalf of. */
  from: Address;
  nonce: number;
  operation: Operation;
  /** Why the contract is expected to reject it, if a dry run said so. */
  predictedRejection: string | null;
};

export type Outcome =
  | { outcome: "SUCCESS"; hash: Hex; blockNumber: bigint; endpoint: string }
  | {
      outcome: "REJECTED";
      /**
       * refused: the endpoint did not accept the transaction.
       * reverted: it was included in a block and the contract reverted it.
       * not-included: a competing transaction took its place.
       */
      stage: "refused" | "reverted" | "not-included";
      reason: string;
      hash: Hex | null;
      blockNumber: bigint | null;
      endpoint: string;
    }
  | { outcome: "FAILED"; reason: string; hash: Hex | null; pending?: boolean };

type Read<T> = T | { error: string };

export type EndpointView = {
  endpoint: Endpoint;
  latest: Read<{ blockNumber: bigint; asset: Asset | null }>;
  finalized: Read<{ blockNumber: bigint; blockHash: Hex; asset: Asset | null }>;
};

/** One endpoint's answer at the shared final block. */
export type SharedFinalizedReading = {
  endpoint: Endpoint;
  reading: Read<{ blockHash: Hex; asset: Asset | null }>;
};

export type EndpointComparison = {
  /** Each enabled endpoint, read at its own newest and its own final block. */
  views: EndpointView[];
  /**
   * When two or more endpoints report a final block, all of them read again
   * at the lowest of those heights, so they are compared at the same block.
   */
  sharedFinalized: {
    blockNumber: bigint;
    readings: SharedFinalizedReading[];
    /**
     * agree: at least two endpoints answered, all with the same block hash,
     * owner and status. disagree: two answers differ. incomplete: fewer than
     * two answered, so nothing was compared. A failed read is not a vote.
     */
    status: "agree" | "disagree" | "incomplete";
  } | null;
};

// ---------------------------------------------------------------- errors

/** The first error in `error`'s chain of causes that passes `test`. */
function findCause<T>(error: unknown, test: (e: unknown) => e is T): T | null {
  for (let e = error, depth = 0; e !== undefined && e !== null && depth < 20; depth++) {
    if (test(e)) return e;
    e = typeof e === "object" && "cause" in e ? e.cause : undefined;
  }
  return null;
}

/** Failures of the connection itself: no answer, a cut-off answer, or one that is not JSON. */
const isTransportFailure = (e: unknown): e is Error =>
  e instanceof TypeError ||
  e instanceof SyntaxError ||
  (e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError"));

/** JSON-RPC errors that unambiguously mean the node could not serve the request. */
const isDefiniteNodeFailure = (e: unknown): e is Error =>
  e instanceof TimeoutError || e instanceof LimitExceededRpcError || e instanceof ResourceUnavailableRpcError;

/** Generic JSON-RPC errors that some nodes also reuse for transaction refusals (e.g. -32603 nonce too low). */
const isAmbiguousNodeFailure = (e: unknown): e is Error =>
  e instanceof InternalRpcError || e instanceof UnknownRpcError;

const TX_REJECTION_PATTERN =
  /revert|VM Exception|nonce too low|nonce has already been used|already known|insufficient funds|intrinsic gas|invalid sender|replacement transaction underpriced|max fee per gas|rlp|typed transaction|signature/i;

/** HTTP answers that mean the endpoint is unusable: down, rate limited, unpaid, or no such URL. */
const FAILING_HTTP_STATUS = [401, 402, 403, 404, 408, 429];

/**
 * True when the error means the endpoint itself is unusable (down, timing
 * out, rate limiting, answering garbage), as opposed to the chain answering
 * "no".
 */
export function isEndpointFailure(error: unknown): boolean {
  if (error instanceof EndpointRejectionError) return false;
  // A decoded revert is the chain's answer, whatever the transport said around it.
  if (contractErrorName(error)) return false;
  const http = findCause(error, (e): e is HttpRequestError => e instanceof HttpRequestError);
  if (http) {
    const status = http.status;
    if (status === undefined || status >= 500 || FAILING_HTTP_STATUS.includes(status)) return true;
  }
  if (findCause(error, isDefiniteNodeFailure) !== null || findCause(error, isTransportFailure) !== null) return true;
  if (findCause(error, isAmbiguousNodeFailure) !== null) {
    return !TX_REJECTION_PATTERN.test(describeError(error));
  }
  return false;
}

export class AllEndpointsFailedError extends Error {
  constructor(readonly attempts: { endpoint: Endpoint; reason: string }[]) {
    super(
      attempts.length === 0
        ? "No endpoint is enabled."
        : `No endpoint is reachable (${attempts.map((a) => `${a.endpoint.name}: ${a.reason}`).join("; ")}).`,
    );
    this.name = "AllEndpointsFailedError";
  }
}

/**
 * An answer from the chain that is not a success (a refusal, a revert, a
 * missing asset), together with the endpoint that gave it. Thrown by
 * `withFailover`; the original error is its `cause`.
 */
export class EndpointRejectionError extends Error {
  constructor(
    readonly endpoint: Endpoint,
    override readonly cause: unknown,
  ) {
    super(describeError(cause), { cause });
    this.name = "EndpointRejectionError";
  }
}

const unwrap = (error: unknown) => (error instanceof EndpointRejectionError ? error.cause : error);

const REJECTION_TEXT: Record<string, string> = {
  NotIssuer: "the signer is not the issuer",
  AssetAlreadyExists: "a license with this id already exists",
  AssetNotFound: "the license does not exist",
  NotOwner: "the signer is not the current owner of the license",
  AssetNotActive: "the license is already REDEEMED",
  InvalidRecipient: "the recipient address is not valid",
};

function contractErrorName(error: unknown): string | null {
  const inner = unwrap(error);
  const revert = findCause(inner, (e): e is ContractFunctionRevertedError => e instanceof ContractFunctionRevertedError);
  if (revert) return revert.data?.errorName ?? revert.reason ?? "reverted";
  // Some chains report the revert only as text.
  const match = /custom error '(\w+)\(/.exec(describeError(inner));
  return match?.[1] ?? null;
}

/** A short, human-readable reason taken from any error. */
export function describeError(error: unknown): string {
  const inner = unwrap(error);
  if (inner instanceof BaseError) {
    const details = inner.walk((e) => e instanceof BaseError && Boolean(e.details));
    return (details instanceof BaseError && details.details) || inner.shortMessage;
  }
  return inner instanceof Error ? inner.message : String(inner);
}

/** Why the contract or the chain said no, in plain words. */
export function describeRejection(error: unknown): string {
  const name = contractErrorName(error);
  if (name) return `${name}: ${REJECTION_TEXT[name] ?? "rejected by the contract"}`;
  return describeError(error);
}

// ---------------------------------------------------------------- endpoints

const clients = new Map<string, PublicClient>();

/** A client for one endpoint. It never retries: failover is handled here. */
export function clientFor(registry: Registry, endpoint: Pick<Endpoint, "url">): PublicClient {
  const key = `${registry.chain.id}|${endpoint.url}`;
  let client = clients.get(key);
  if (!client) {
    client = createPublicClient({
      chain: registry.chain,
      transport: http(endpoint.url, { retryCount: 0, timeout: 15_000 }),
    });
    clients.set(key, client);
  }
  return client;
}

/**
 * Run `fn` against the first enabled endpoint that works. An endpoint that is
 * down is skipped. An answer from the chain, including an error, is final: it
 * is thrown as an `EndpointRejectionError` naming the endpoint that gave it.
 */
export async function withFailover<T>(
  registry: Registry,
  endpoints: Endpoint[],
  fn: (client: PublicClient, endpoint: Endpoint) => Promise<T>,
): Promise<{ value: T; endpoint: Endpoint }> {
  const attempts: { endpoint: Endpoint; reason: string }[] = [];
  for (const endpoint of endpoints) {
    if (!endpoint.enabled) continue;
    try {
      return { value: await fn(clientFor(registry, endpoint), endpoint), endpoint };
    } catch (error) {
      if (error instanceof EndpointRejectionError) throw error;
      if (!isEndpointFailure(error)) throw new EndpointRejectionError(endpoint, error);
      attempts.push({ endpoint, reason: describeError(error) });
    }
  }
  throw new AllEndpointsFailedError(attempts);
}

// ---------------------------------------------------------------- asset ids

export function newAssetId(): Hex {
  return uuidToAssetId(crypto.randomUUID());
}

// ---------------------------------------------------------------- reads

type BlockRef = { blockNumber?: bigint };

function statusName(status: number): AssetStatusName {
  if (status === AssetStatus.ACTIVE) return "ACTIVE";
  if (status === AssetStatus.REDEEMED) return "REDEEMED";
  throw new Error(`The contract reported an unexpected status ${status}.`);
}

function toAsset(id: Hex, raw: { owner: Address; status: number; label: string }): Asset {
  return { id, owner: getAddress(raw.owner), status: statusName(raw.status), label: raw.label };
}

/** Current state of one asset, or null if it does not exist. */
export async function readAsset(
  client: PublicClient,
  registry: Registry,
  assetId: Hex,
  at: BlockRef = {},
): Promise<Asset | null> {
  try {
    const raw = await client.readContract({
      address: registry.address,
      abi: assetRegistryAbi,
      functionName: "getAsset",
      args: [assetId],
      ...at,
    });
    return toAsset(assetId, raw);
  } catch (error) {
    if (contractErrorName(error) === "AssetNotFound") return null;
    throw error;
  }
}

/** Current owner of one asset, or null if it does not exist. Needs no listing of all assets. */
export async function readOwner(client: PublicClient, registry: Registry, assetId: Hex): Promise<Address | null> {
  try {
    return getAddress(
      await client.readContract({
        address: registry.address,
        abi: assetRegistryAbi,
        functionName: "ownerOf",
        args: [assetId],
      }),
    );
  } catch (error) {
    if (contractErrorName(error) === "AssetNotFound") return null;
    throw error;
  }
}

/** Every asset in the registry, in the order they were issued. */
export async function listAssets(client: PublicClient, registry: Registry): Promise<Asset[]> {
  const [ids, assets] = await client.readContract({
    address: registry.address,
    abi: assetRegistryAbi,
    functionName: "getAllAssets",
  });
  return ids.map((id, i) => toAsset(id, assets[i] as (typeof assets)[number]));
}

const OPERATION_NAMES = {
  [OperationType.ISSUE]: "ISSUE",
  [OperationType.TRANSFER]: "TRANSFER",
  [OperationType.REDEEM]: "REDEEM",
} as const;

/** Full history of one asset, oldest first. */
export async function readHistory(
  client: PublicClient,
  registry: Registry,
  assetId: Hex,
): Promise<HistoryEntry[]> {
  const entries = await client.readContract({
    address: registry.address,
    abi: assetRegistryAbi,
    functionName: "getHistory",
    args: [assetId],
  });
  const party = (a: Address) => (a === zeroAddress ? null : getAddress(a));
  return entries.map((e) => {
    const type = OPERATION_NAMES[e.opType as keyof typeof OPERATION_NAMES];
    if (!type) throw new Error(`The contract reported an unexpected operation type ${e.opType}.`);
    return {
      opId: e.opId,
      type,
      assetId: e.assetId,
      from: party(e.from),
      to: party(e.to),
      timestamp: Number(e.timestamp),
    };
  });
}

export async function readIssuer(client: PublicClient, registry: Registry): Promise<Address> {
  return getAddress(
    await client.readContract({
      address: registry.address,
      abi: assetRegistryAbi,
      functionName: "issuer",
    }),
  );
}

/**
 * The asset at a past block. Null if it was not issued yet, or if the
 * contract itself did not exist yet at that block.
 */
async function readAssetAt(
  client: PublicClient,
  registry: Registry,
  assetId: Hex,
  blockNumber: bigint,
  deploymentBlockNumber: bigint | undefined,
): Promise<Asset | null> {
  if (deploymentBlockNumber !== undefined && blockNumber < deploymentBlockNumber) return null;
  try {
    return await readAsset(client, registry, assetId, { blockNumber });
  } catch (error) {
    // No code at the address at that block: the contract is newer than it.
    if (findCause(error, (e): e is ContractFunctionZeroDataError => e instanceof ContractFunctionZeroDataError)) {
      return null;
    }
    throw error;
  }
}

async function attempt<T>(fn: () => Promise<T>): Promise<Read<T>> {
  try {
    return await fn();
  } catch (error) {
    return { error: describeError(error) };
  }
}

const sameAsset = (a: Asset | null, b: Asset | null) =>
  a === null || b === null ? a === b : a.owner === b.owner && a.status === b.status;

/**
 * Read one asset from every enabled endpoint separately, at its newest block
 * and at its last final block, so the answers can be compared side by side.
 * Endpoints whose final blocks differ are also compared at the lowest of
 * them, where each must report the same block hash, owner and status.
 *
 * `deploymentBlockNumber` is the block the contract was deployed in: before
 * it, the asset cannot exist and is not looked up.
 */
export async function compareEndpoints(
  registry: Registry,
  endpoints: Endpoint[],
  assetId: Hex,
  deploymentBlockNumber?: bigint,
): Promise<EndpointComparison> {
  const normalizeUrl = (url: string) => url.trim().replace(/\/+$/, "");
  const views = await Promise.all(
    endpoints
      .filter((e) => e.enabled)
      .map(async (endpoint): Promise<EndpointView> => {
        const client = clientFor(registry, endpoint);
        const [latest, finalized] = await Promise.all([
          attempt(async () => {
            const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
            return { blockNumber, asset: await readAsset(client, registry, assetId, { blockNumber }) };
          }),
          attempt(async () => {
            const block = await client.getBlock({ blockTag: "finalized" });
            return {
              blockNumber: block.number,
              blockHash: block.hash,
              asset: await readAssetAt(client, registry, assetId, block.number, deploymentBlockNumber),
            };
          }),
        ]);
        return { endpoint, latest, finalized };
      }),
  );

  // Exclude duplicate URLs from independent finalized comparison so the same server
  // listed twice cannot manufacture agreement.
  const seenFinalUrls = new Set<string>();
  const final = views.flatMap((v) => {
    if ("error" in v.finalized) return [];
    const key = normalizeUrl(v.endpoint.url);
    if (seenFinalUrls.has(key)) return [];
    seenFinalUrls.add(key);
    return [{ endpoint: v.endpoint, final: v.finalized }];
  });
  if (final.length < 2) return { views, sharedFinalized: null };

  const blockNumber = final.reduce((min, f) => (f.final.blockNumber < min ? f.final.blockNumber : min), final[0]!.final.blockNumber);
  const readings = await Promise.all(
    final.map(async ({ endpoint, final: own }): Promise<SharedFinalizedReading> => {
      if (own.blockNumber === blockNumber) {
        return { endpoint, reading: { blockHash: own.blockHash, asset: own.asset } };
      }
      const client = clientFor(registry, endpoint);
      return {
        endpoint,
        reading: await attempt(async () => {
          const block = await client.getBlock({ blockNumber });
          return {
            blockHash: block.hash,
            asset: await readAssetAt(client, registry, assetId, blockNumber, deploymentBlockNumber),
          };
        }),
      };
    }),
  );
  const answers = readings.flatMap((r) => ("error" in r.reading ? [] : [r.reading]));
  const first = answers[0];
  const allMatch =
    first !== undefined &&
    answers.every((a) => a.blockHash === first.blockHash && sameAsset(a.asset, first.asset));
  const status = answers.length < 2 ? "incomplete" : allMatch ? "agree" : "disagree";
  return { views, sharedFinalized: { blockNumber, readings, status } };
}

// ---------------------------------------------------------------- signing

function contractCall(operation: Operation) {
  switch (operation.kind) {
    case "issue":
      return { functionName: "issue", args: [operation.assetId, operation.to, operation.label] } as const;
    case "transfer":
      return { functionName: "transfer", args: [operation.assetId, operation.to] } as const;
    case "redeem":
      return { functionName: "redeem", args: [operation.assetId] } as const;
  }
}

/** The operation a transaction's input calls on the registry, if it calls one. */
function decodeOperation(input: Hex): Operation | null {
  try {
    const call = decodeFunctionData({ abi: assetRegistryAbi, data: input });
    switch (call.functionName) {
      case "issue":
        return { kind: "issue", assetId: call.args[0], to: call.args[1], label: call.args[2] };
      case "transfer":
        return { kind: "transfer", assetId: call.args[0], to: call.args[1] };
      case "redeem":
        return { kind: "redeem", assetId: call.args[0] };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/**
 * Dry-run an operation as `from` and return the gas it would use. Throws,
 * with the contract's reason, if the operation would be rejected.
 */
async function estimateOperationGas(
  client: PublicClient,
  registry: Registry,
  from: Address,
  operation: Operation,
  blockNumber?: bigint,
): Promise<bigint> {
  const call = contractCall(operation);
  try {
    return await client.estimateGas({
      account: from,
      to: registry.address,
      data: encodeFunctionData({ abi: assetRegistryAbi, ...call }),
      ...(blockNumber === undefined ? {} : { blockNumber }),
    });
  } catch (error) {
    if (!(error instanceof BaseError)) throw error;
    // Decode the revert with the contract's ABI, as estimateContractGas would.
    throw getContractError(error, { abi: assetRegistryAbi, address: registry.address, sender: from, ...call });
  }
}

/**
 * Gas limit used when the dry run says the contract will revert, so it
 * cannot produce an estimate. A revert stops early; issuing writes the most.
 */
const FALLBACK_GAS: Record<Operation["kind"], bigint> = {
  issue: 200_000n,
  transfer: 120_000n,
  redeem: 120_000n,
};

async function buildTransaction(
  client: PublicClient,
  registry: Registry,
  from: Address,
  operation: Operation,
  nonce: number | undefined,
) {
  const [resolvedNonce, fees] = await Promise.all([
    nonce ?? client.getTransactionCount({ address: from, blockTag: "pending" }),
    client.estimateFeesPerGas(),
  ]);

  // Dry run. A revert here predicts a rejection but does not stop us: the
  // transaction is still sent, so that the chain is what rejects it. Any
  // other failure (no funds, a broken endpoint) is a real error.
  let gas: bigint;
  let predictedRejection: string | null = null;
  try {
    gas = ((await estimateOperationGas(client, registry, from, operation)) * 13n) / 10n;
  } catch (error) {
    if (!contractErrorName(error)) throw error;
    gas = FALLBACK_GAS[operation.kind];
    predictedRejection = describeRejection(error);
  }

  return {
    predictedRejection,
    nonce: resolvedNonce,
    transaction: {
      chainId: registry.chain.id,
      type: "eip1559",
      to: registry.address,
      data: encodeFunctionData({ abi: assetRegistryAbi, ...contractCall(operation) }),
      nonce: resolvedNonce,
      gas,
      maxFeePerGas: fees.maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    } as const,
  };
}

/**
 * Sign an operation with the account's private key, without sending it.
 * The key never leaves this process; only the signed bytes are sent later.
 */
export async function signOperation(
  client: PublicClient,
  registry: Registry,
  account: PrivateKeyAccount,
  operation: Operation,
  options: { nonce?: number } = {},
): Promise<PreparedTransaction> {
  const built = await buildTransaction(client, registry, account.address, operation, options.nonce);
  const raw = await account.signTransaction(built.transaction);
  return {
    raw,
    hash: keccak256(raw),
    signer: account.address,
    from: account.address,
    nonce: built.nonce,
    operation,
    predictedRejection: built.predictedRejection,
  };
}

/**
 * Build the same transaction `from` would send, but with no signature at all.
 * Used to show that the chain refuses an operation nobody authorized.
 */
export async function unsignedOperation(
  client: PublicClient,
  registry: Registry,
  from: Address,
  operation: Operation,
  options: { nonce?: number } = {},
): Promise<PreparedTransaction> {
  const built = await buildTransaction(client, registry, from, operation, options.nonce);
  return {
    raw: serializeTransaction(built.transaction),
    hash: null,
    signer: null,
    from,
    nonce: built.nonce,
    operation,
    predictedRejection: built.predictedRejection,
  };
}

/**
 * The account whose signature is on a raw transaction, recovered from the
 * bytes alone. Null if the transaction carries no signature.
 */
export async function recoverSigner(raw: Hex): Promise<Address | null> {
  const transaction = parseTransaction(raw);
  if (transaction.r === undefined || transaction.s === undefined) return null;
  return getAddress(await recoverTransactionAddress({ serializedTransaction: raw as TransactionSerialized }));
}

// ---------------------------------------------------------------- sending

async function findReceipt(client: PublicClient, hash: Hex) {
  try {
    return await client.getTransactionReceipt({ hash });
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) return null;
    // Some endpoints answer "not found" in their own words.
    if (!isEndpointFailure(error) && /not\s*found|unknown transaction/i.test(describeError(error))) {
      return null;
    }
    throw error;
  }
}

/** Ask the chain why an included transaction reverted, by re-running it just before its block. */
async function explainRevert(
  client: PublicClient,
  registry: Registry,
  hash: Hex,
  blockNumber: bigint,
  known?: { from: Address; operation: Operation },
): Promise<string> {
  let call = known;
  if (!call) {
    const tx = await client.getTransaction({ hash });
    const operation = tx.to && getAddress(tx.to) === getAddress(registry.address) ? decodeOperation(tx.input) : null;
    if (!operation) return tx.input === "0x" ? "ETH transfer reverted" : "the transaction reverted";
    call = { from: tx.from, operation };
  }
  try {
    await estimateOperationGas(client, registry, call.from, call.operation, blockNumber - 1n);
  } catch (error) {
    if (contractErrorName(error)) return describeRejection(error);
  }
  return "the contract reverted the transaction";
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A transaction an endpoint has accepted: enough to follow it up after a reload. */
export type Broadcast = { hash: Hex; endpoint: string; from: Address; nonce: number };

export type SendOptions = {
  /** Give up waiting for a block after this long. */
  timeoutMs?: number;
  pollMs?: number;
  /**
   * Called as soon as an endpoint has accepted the transaction, before it is
   * in a block, so the hash can be saved and followed up after a reload.
   */
  onBroadcast?: (sent: Broadcast) => void;
};

function timing(registry: Registry, options: SendOptions) {
  const local = registry.chain.id === hardhat.id;
  return {
    timeoutMs: options.timeoutMs ?? (local ? 15_000 : 240_000),
    pollMs: options.pollMs ?? (local ? 100 : 3_000),
  };
}

/** What to follow on the chain once a transaction has been broadcast. */
type Tracked = {
  hash: Hex;
  /** Sender and nonce, to notice when another transaction takes this one's place. */
  from?: Address;
  nonce?: number;
  /** The endpoint that accepted it; reported as the outcome's endpoint. */
  sentVia?: Endpoint;
  /** Reason a revert happened, if already known from the dry run. */
  predictedRejection?: string | null;
  operation?: Operation;
};

/** Search every enabled endpoint so a responsive-but-lagging primary cannot hide a mined receipt. */
async function findReceiptAnywhere(registry: Registry, endpoints: Endpoint[], hash: Hex) {
  const attempts: { endpoint: Endpoint; reason: string }[] = [];
  const seenUrls = new Set<string>();
  let answered = 0;
  for (const endpoint of endpoints) {
    if (!endpoint.enabled || seenUrls.has(endpoint.url)) continue;
    seenUrls.add(endpoint.url);
    try {
      const receipt = await findReceipt(clientFor(registry, endpoint), hash);
      answered++;
      if (receipt) return { receipt, endpoint };
    } catch (error) {
      if (!isEndpointFailure(error)) throw new EndpointRejectionError(endpoint, error);
      attempts.push({ endpoint, reason: describeError(error) });
    }
  }
  if (answered === 0) throw new AllEndpointsFailedError(attempts);
  return null;
}

async function outcomeFromReceipt(
  registry: Registry,
  receipt: { status: "success" | "reverted"; blockNumber: bigint },
  via: Endpoint,
  tx: Pick<Tracked, "hash" | "from" | "sentVia" | "predictedRejection" | "operation">,
): Promise<Outcome> {
  const endpoint = (tx.sentVia ?? via).name;
  if (receipt.status === "success") {
    return { outcome: "SUCCESS", hash: tx.hash, blockNumber: receipt.blockNumber, endpoint };
  }
  const known = tx.operation && tx.from ? { from: tx.from, operation: tx.operation } : undefined;
  const reason =
    tx.predictedRejection ||
    (await explainRevert(clientFor(registry, via), registry, tx.hash, receipt.blockNumber, known).catch(
      (error) => `reverted (the reason could not be read: ${describeError(error)})`,
    ));
  return { outcome: "REJECTED", stage: "reverted", reason, hash: tx.hash, blockNumber: receipt.blockNumber, endpoint };
}

/**
 * Follow a broadcast transaction until it is in a block, a competing
 * transaction has taken its nonce, or `deadline` passes (then null).
 * Endpoints that briefly fail are waited out, not treated as the end.
 */
async function track(
  registry: Registry,
  endpoints: Endpoint[],
  tx: Tracked,
  deadline: number,
  pollMs: number,
): Promise<Outcome | null> {
  const run = <T>(fn: (client: PublicClient, endpoint: Endpoint) => Promise<T>) =>
    withFailover(registry, endpoints, fn);

  const notIncluded = (via: Endpoint): Outcome => ({
    outcome: "REJECTED",
    stage: "not-included",
    reason: "a conflicting transaction from the same account was included instead",
    hash: tx.hash,
    blockNumber: null,
    endpoint: (tx.sentVia ?? via).name,
  });

  /** The sender's nonce has moved past ours at `endpoint`, and it has no receipt for us. */
  const overtakenAt = async (client: PublicClient) => {
    if (tx.from === undefined || tx.nonce === undefined) return false;
    const used = await client.getTransactionCount({ address: tx.from, blockTag: "latest" });
    // Checked after the nonce: our own transaction may have landed in between.
    return used > tx.nonce && (await findReceipt(client, tx.hash)) === null;
  };

  /** Ask another enabled endpoint, if there is one, to confirm what `seenBy` reported. */
  const confirmedElsewhere = async (seenBy: Endpoint) => {
    for (const other of endpoints) {
      if (!other.enabled || other.id === seenBy.id || other.url === seenBy.url) continue;
      try {
        return await overtakenAt(clientFor(registry, other));
      } catch (error) {
        if (!isEndpointFailure(error)) throw error;
      }
    }
    return false;
  };

  /** One look at the chain: an outcome, "overtaken once", or nothing yet. */
  const poll = async (): Promise<{ outcome: Outcome } | { overtakenBy: Endpoint } | null> => {
    const found = await findReceiptAnywhere(registry, endpoints, tx.hash);
    if (found) return { outcome: await outcomeFromReceipt(registry, found.receipt, found.endpoint, tx) };
    const overtaken = await run((c) => overtakenAt(c));
    return overtaken.value ? { overtakenBy: overtaken.endpoint } : null;
  };

  // A single sighting of the nonce having moved on could be one endpoint
  // lagging behind another; it must be seen in two polls in a row, or be
  // confirmed by a second endpoint, before the transaction is declared left
  // out. At the deadline, a first sighting still gets its second poll, so a
  // transaction that has lost is not reported as possibly pending.
  let overtakenPolls = 0;
  for (;;) {
    try {
      const seen = await poll();
      if (seen && "outcome" in seen) return seen.outcome;
      if (seen) {
        overtakenPolls++;
        if (overtakenPolls >= 2 || (await confirmedElsewhere(seen.overtakenBy))) return notIncluded(seen.overtakenBy);
      } else {
        overtakenPolls = 0;
      }
    } catch (error) {
      // Every endpoint failing at once is usually a short outage: keep waiting.
      if (!(error instanceof AllEndpointsFailedError)) throw error;
      overtakenPolls = 0;
    }
    if (Date.now() >= deadline && overtakenPolls === 0) return null;
    await sleep(pollMs);
  }
}

const stillPending = (timeoutMs: number, hash: Hex): Outcome => ({
  outcome: "FAILED",
  reason: `not included in a block within ${Math.round(timeoutMs / 1000)} s; it may still be pending`,
  hash,
  pending: true,
});

/**
 * Send prepared bytes exactly as they are and report what the chain did with
 * them. Sending the same bytes again is allowed here on purpose: showing that
 * a replay is rejected requires actually trying it.
 */
export async function sendPrepared(
  registry: Registry,
  endpoints: Endpoint[],
  tx: PreparedTransaction,
  options: SendOptions = {},
): Promise<Outcome> {
  const { timeoutMs, pollMs } = timing(registry, options);
  const run = <T>(fn: (client: PublicClient, endpoint: Endpoint) => Promise<T>) =>
    withFailover(registry, endpoints, fn);
  const hash = tx.hash;

  try {
    // Was this exact transaction already included before we send it?
    const earlier = hash ? (await findReceiptAnywhere(registry, endpoints, hash))?.receipt ?? null : null;
    const alreadyIncluded = earlier
      ? `this exact transaction was already included in block ${earlier.blockNumber}`
      : null;

    let sentVia: Endpoint;
    try {
      sentVia = (await run((c) => c.sendRawTransaction({ serializedTransaction: tx.raw }))).endpoint;
    } catch (error) {
      if (!(error instanceof EndpointRejectionError)) throw error;
      // The endpoint said no. One exception: a simulated chain reports a
      // transaction that reverted as an error even though it was included.
      const included = hash && !earlier ? await run((c) => findReceipt(c, hash)) : null;
      if (hash && included?.value) {
        return outcomeFromReceipt(registry, included.value, included.endpoint, {
          hash,
          from: tx.from,
          sentVia: error.endpoint,
          predictedRejection: tx.predictedRejection,
          operation: tx.operation,
        });
      }
      // Nodes word this differently ("failed to decode", "input too short"),
      // but the cause is known here: there is no signature to check.
      const reason = tx.signer
        ? describeRejection(error)
        : `the transaction has no signature (${describeRejection(error)})`;
      return {
        outcome: "REJECTED",
        stage: "refused",
        reason: alreadyIncluded ? `${reason} (${alreadyIncluded})` : reason,
        hash,
        blockNumber: earlier?.blockNumber ?? null,
        endpoint: error.endpoint.name,
      };
    }

    if (earlier) {
      // The endpoint took the bytes without complaint, but a transaction can
      // be included only once, so nothing new will happen.
      return {
        outcome: "REJECTED",
        stage: "refused",
        reason: `not executed again: ${alreadyIncluded}`,
        hash,
        blockNumber: earlier.blockNumber,
        endpoint: sentVia.name,
      };
    }

    if (!hash) {
      return {
        outcome: "FAILED",
        reason: `${sentVia.name} accepted a transaction with no signature, so it cannot be followed`,
        hash: null,
      };
    }
    options.onBroadcast?.({ hash, endpoint: sentVia.name, from: tx.from, nonce: tx.nonce });

    const outcome = await track(
      registry,
      endpoints,
      { hash, from: tx.from, nonce: tx.nonce, sentVia, predictedRejection: tx.predictedRejection, operation: tx.operation },
      Date.now() + timeoutMs,
      pollMs,
    );
    return outcome ?? stillPending(timeoutMs, hash);
  } catch (error) {
    return { outcome: "FAILED", reason: describeError(error), hash };
  }
}

/**
 * Find out what became of a transaction that was broadcast earlier, for
 * example before a page reload. Returns null while no block contains it and
 * nothing has taken its place. Give `from` and `nonce` to also detect a
 * competing transaction having been included instead.
 */
export async function resolveTransaction(
  registry: Registry,
  endpoints: Endpoint[],
  hash: Hex,
  context: { from?: Address; nonce?: number } = {},
): Promise<Outcome | null> {
  const { pollMs } = timing(registry, {});
  // A deadline in the past means: look (twice if needed), do not wait.
  return track(registry, endpoints, { hash, ...context }, Date.now(), pollMs);
}

/** Sign an operation and send it, using the first endpoint that works. */
export async function executeOperation(
  registry: Registry,
  endpoints: Endpoint[],
  account: PrivateKeyAccount,
  operation: Operation,
  options: SendOptions = {},
): Promise<{ outcome: Outcome; transaction: PreparedTransaction | null }> {
  let transaction: PreparedTransaction;
  try {
    transaction = (
      await withFailover(registry, endpoints, (c) => signOperation(c, registry, account, operation))
    ).value;
  } catch (error) {
    return { outcome: { outcome: "FAILED", reason: describeError(error), hash: null }, transaction: null };
  }
  return { outcome: await sendPrepared(registry, endpoints, transaction, options), transaction };
}

/** Send plain ETH from one account to another, to cover the recipient's fees. */
export async function sendEth(
  registry: Registry,
  endpoints: Endpoint[],
  account: PrivateKeyAccount,
  to: Address,
  value: bigint,
  options: SendOptions = {},
): Promise<Outcome> {
  const { timeoutMs, pollMs } = timing(registry, options);
  let hash: Hex | null = null;
  try {
    const { value: signed } = await withFailover(registry, endpoints, async (client) => {
      // The gas a payment needs depends on the network and on whether the
      // recipient account is new, so it is asked for, never assumed.
      const [nonce, fees, gas] = await Promise.all([
        client.getTransactionCount({ address: account.address, blockTag: "pending" }),
        client.estimateFeesPerGas(),
        client.estimateGas({ account: account.address, to, value }),
      ]);
      const raw = await account.signTransaction({
        chainId: registry.chain.id,
        type: "eip1559",
        to,
        value,
        nonce,
        gas: (gas * 13n) / 10n,
        maxFeePerGas: fees.maxFeePerGas,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      });
      return { raw, nonce };
    });
    const sent = await withFailover(registry, endpoints, (c) =>
      c.sendRawTransaction({ serializedTransaction: signed.raw }),
    );
    hash = keccak256(signed.raw);
    options.onBroadcast?.({ hash, endpoint: sent.endpoint.name, from: account.address, nonce: signed.nonce });

    const outcome = await track(
      registry,
      endpoints,
      { hash, from: account.address, nonce: signed.nonce, sentVia: sent.endpoint },
      Date.now() + timeoutMs,
      pollMs,
    );
    return outcome ?? stillPending(timeoutMs, hash);
  } catch (error) {
    return { outcome: "FAILED", reason: describeError(error), hash };
  }
}
