/**
 * Everything the app does on the chain: reading asset state, signing
 * operations locally and sending them through one or more endpoints.
 *
 * This module holds no state of its own and does not touch the browser, so it
 * can be tested directly against a chain.
 */
import { AssetStatus, OperationType, assetRegistryAbi } from "@blockchain-course/contracts";
import {
  type Address,
  BaseError,
  type Chain,
  ContractFunctionRevertedError,
  type Hex,
  HttpRequestError,
  type PublicClient,
  TimeoutError,
  TransactionReceiptNotFoundError,
  createPublicClient,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  serializeTransaction,
  zeroAddress,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";

// ---------------------------------------------------------------- types

/** A server used to reach the chain. */
export type Endpoint = { id: string; name: string; url: string; enabled: boolean };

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
       * reverted: it was included in a block and the contract cancelled it.
       * not-included: a competing transaction took its place.
       */
      stage: "refused" | "reverted" | "not-included";
      reason: string;
      hash: Hex | null;
      blockNumber: bigint | null;
      endpoint: string;
    }
  | { outcome: "FAILED"; reason: string; hash: Hex | null };

export type EndpointView = {
  endpoint: Endpoint;
  latest: { blockNumber: bigint; asset: Asset | null } | { error: string };
  finalized: { blockNumber: bigint; blockHash: Hex; asset: Asset | null } | { error: string };
};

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
 * True when the error means the endpoint itself is unusable (down, timing
 * out, rate limiting), as opposed to the chain answering "no".
 */
export function isEndpointFailure(error: unknown): boolean {
  if (!(error instanceof BaseError)) return error instanceof TypeError;
  const cause = error.walk((e) => e instanceof HttpRequestError || e instanceof TimeoutError);
  if (cause instanceof TimeoutError) return true;
  if (cause instanceof HttpRequestError) {
    const status = cause.status;
    return status === undefined || status >= 500 || [401, 403, 404, 408, 429].includes(status);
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
 * Run `fn` against the first enabled endpoint that works. An endpoint that is
 * down is skipped; an answer from the chain, including an error, is final.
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
      if (!isEndpointFailure(error)) throw error;
      attempts.push({ endpoint, reason: describeError(error) });
    }
  }
  throw new AllEndpointsFailedError(attempts);
}

// ---------------------------------------------------------------- errors

const REJECTION_TEXT: Record<string, string> = {
  NotIssuer: "the signer is not the issuer",
  AssetAlreadyExists: "a license with this id already exists",
  AssetNotFound: "the license does not exist",
  NotOwner: "the signer is not the current owner of the license",
  AssetNotActive: "the license is already REDEEMED (activated)",
  InvalidRecipient: "the recipient address is not valid",
};

function contractErrorName(error: unknown): string | null {
  if (!(error instanceof BaseError)) return null;
  const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
  if (revert instanceof ContractFunctionRevertedError) {
    return revert.data?.errorName ?? revert.reason ?? "reverted";
  }
  // Some chains report the revert only as text.
  const match = /custom error '(\w+)\(/.exec(describeError(error));
  return match?.[1] ?? null;
}

/** A short, human-readable reason taken from any error. */
export function describeError(error: unknown): string {
  if (error instanceof BaseError) {
    const details = error.walk((e) => e instanceof BaseError && Boolean(e.details));
    return (details instanceof BaseError && details.details) || error.shortMessage;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Why the contract or the chain said no, in plain words. */
export function describeRejection(error: unknown): string {
  const name = contractErrorName(error);
  if (name) return `${name}: ${REJECTION_TEXT[name] ?? "rejected by the contract"}`;
  return describeError(error);
}

// ---------------------------------------------------------------- asset ids

/** Convert a UUID string to the 16-byte value the contract uses. */
export function uuidToAssetId(uuid: string): Hex {
  const hex = uuid.trim().toLowerCase().replaceAll("-", "").replace(/^0x/, "");
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error(`"${uuid}" is not a UUID.`);
  return `0x${hex}`;
}

/** Convert the contract's 16-byte asset id back to a UUID string. */
export function assetIdToUuid(assetId: Hex): string {
  const h = assetId.slice(2);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function newAssetId(): Hex {
  return uuidToAssetId(crypto.randomUUID());
}

// ---------------------------------------------------------------- reads

type BlockRef = { blockNumber?: bigint };

function toAsset(id: Hex, raw: { owner: Address; status: number; label: string }): Asset {
  return {
    id,
    owner: getAddress(raw.owner),
    status: raw.status === AssetStatus.REDEEMED ? "REDEEMED" : "ACTIVE",
    label: raw.label,
  };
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
  return entries.map((e) => ({
    opId: e.opId,
    type: OPERATION_NAMES[e.opType as keyof typeof OPERATION_NAMES],
    assetId: e.assetId,
    from: party(e.from),
    to: party(e.to),
    timestamp: Number(e.timestamp),
  }));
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
 * Read one asset from every enabled endpoint separately, at its newest block
 * and at its last final block, so the answers can be compared side by side.
 */
export async function compareEndpoints(
  registry: Registry,
  endpoints: Endpoint[],
  assetId: Hex,
): Promise<EndpointView[]> {
  return Promise.all(
    endpoints
      .filter((e) => e.enabled)
      .map(async (endpoint): Promise<EndpointView> => {
        const client = clientFor(registry, endpoint);
        const attempt = async <T>(fn: () => Promise<T>): Promise<T | { error: string }> => {
          try {
            return await fn();
          } catch (error) {
            return { error: describeError(error) };
          }
        };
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
              asset: await readAsset(client, registry, assetId, { blockNumber: block.number }).catch(
                (error) => {
                  // The contract itself may be newer than the last final block.
                  if (/returned no data/.test(describeError(error) + String(error))) return null;
                  throw error;
                },
              ),
            };
          }),
        ]);
        return { endpoint, latest, finalized };
      }),
  );
}

// ---------------------------------------------------------------- signing

function contractCall(operation: Operation) {
  switch (operation.kind) {
    case "issue":
      return {
        functionName: "issue",
        args: [operation.assetId, operation.to, operation.label],
      } as const;
    case "transfer":
      return { functionName: "transfer", args: [operation.assetId, operation.to] } as const;
    case "redeem":
      return { functionName: "redeem", args: [operation.assetId] } as const;
  }
}

/**
 * Dry-run an operation as `from` and return the gas it would use. Throws,
 * with the contract's reason, if the operation would be rejected.
 */
function estimateOperationGas(
  client: PublicClient,
  registry: Registry,
  from: Address,
  operation: Operation,
  blockNumber?: bigint,
): Promise<bigint> {
  const base = {
    address: registry.address,
    abi: assetRegistryAbi,
    account: from,
    ...(blockNumber === undefined ? {} : { blockNumber }),
  } as const;
  switch (operation.kind) {
    case "issue":
      return client.estimateContractGas({
        ...base,
        functionName: "issue",
        args: [operation.assetId, operation.to, operation.label],
      });
    case "transfer":
      return client.estimateContractGas({
        ...base,
        functionName: "transfer",
        args: [operation.assetId, operation.to],
      });
    case "redeem":
      return client.estimateContractGas({ ...base, functionName: "redeem", args: [operation.assetId] });
  }
}

/** Gas limit used when a dry run fails and so cannot produce an estimate. */
const FALLBACK_GAS = 300_000n;

async function buildTransaction(
  client: PublicClient,
  registry: Registry,
  from: Address,
  operation: Operation,
  nonce: number | undefined,
) {
  const call = contractCall(operation);
  const [resolvedNonce, fees] = await Promise.all([
    nonce ?? client.getTransactionCount({ address: from, blockTag: "pending" }),
    client.estimateFeesPerGas(),
  ]);

  // Dry run. A failure here predicts a rejection but does not stop us: the
  // transaction is still sent, so that the chain is what rejects it.
  let gas = FALLBACK_GAS;
  let predictedRejection: string | null = null;
  try {
    gas = ((await estimateOperationGas(client, registry, from, operation)) * 13n) / 10n;
  } catch (error) {
    if (isEndpointFailure(error)) throw error;
    predictedRejection = describeRejection(error);
  }

  return {
    predictedRejection,
    nonce: resolvedNonce,
    transaction: {
      chainId: registry.chain.id,
      type: "eip1559",
      to: registry.address,
      data: encodeFunctionData({ abi: assetRegistryAbi, ...call }),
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

/** Ask the chain why a transaction that reverted would revert. */
async function explainRevert(
  client: PublicClient,
  registry: Registry,
  tx: PreparedTransaction,
  blockNumber: bigint,
): Promise<string> {
  if (tx.predictedRejection) return tx.predictedRejection;
  try {
    await estimateOperationGas(client, registry, tx.from, tx.operation, blockNumber - 1n);
  } catch (error) {
    if (!isEndpointFailure(error)) return describeRejection(error);
  }
  return "the contract cancelled the transaction";
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type SendOptions = {
  /** Give up waiting for a block after this long. */
  timeoutMs?: number;
  pollMs?: number;
};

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
  const local = registry.chain.id === 31337;
  const timeoutMs = options.timeoutMs ?? (local ? 15_000 : 240_000);
  const pollMs = options.pollMs ?? (local ? 100 : 3_000);
  const run = <T>(fn: (client: PublicClient, endpoint: Endpoint) => Promise<T>) =>
    withFailover(registry, endpoints, fn);

  try {
    // Was this exact transaction already included before we send it?
    const earlier = tx.hash ? (await run((c) => findReceipt(c, tx.hash as Hex))).value : null;
    const alreadyIncluded = earlier
      ? `this exact transaction was already included in block ${earlier.blockNumber}`
      : null;

    let sentVia: Endpoint;
    try {
      const sent = await run((c) => c.sendRawTransaction({ serializedTransaction: tx.raw }));
      sentVia = sent.endpoint;
    } catch (error) {
      if (error instanceof AllEndpointsFailedError) throw error;
      // The endpoint said no. One exception: a simulated chain reports a
      // transaction that reverted as an error even though it was included.
      const included =
        tx.hash && !earlier ? await run((c) => findReceipt(c, tx.hash as Hex)) : null;
      if (included?.value) {
        return {
          outcome: "REJECTED",
          stage: "reverted",
          reason: await explainRevert(
            clientFor(registry, included.endpoint),
            registry,
            tx,
            included.value.blockNumber,
          ),
          hash: tx.hash,
          blockNumber: included.value.blockNumber,
          endpoint: included.endpoint.name,
        };
      }
      const endpoint = endpoints.find((e) => e.enabled)?.name ?? "";
      const reason = describeRejection(error);
      return {
        outcome: "REJECTED",
        stage: "refused",
        reason: alreadyIncluded ? `${reason} (${alreadyIncluded})` : reason,
        hash: tx.hash,
        blockNumber: earlier?.blockNumber ?? null,
        endpoint,
      };
    }

    if (earlier) {
      // The endpoint took the bytes without complaint, but a transaction can
      // be included only once, so nothing new will happen.
      return {
        outcome: "REJECTED",
        stage: "refused",
        reason: `not executed again: ${alreadyIncluded}`,
        hash: tx.hash,
        blockNumber: earlier.blockNumber,
        endpoint: sentVia.name,
      };
    }

    const hash = tx.hash as Hex;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const { value: receipt, endpoint } = await run((c) => findReceipt(c, hash));
      if (receipt) {
        if (receipt.status === "success") {
          return { outcome: "SUCCESS", hash, blockNumber: receipt.blockNumber, endpoint: sentVia.name };
        }
        return {
          outcome: "REJECTED",
          stage: "reverted",
          reason: await explainRevert(clientFor(registry, endpoint), registry, tx, receipt.blockNumber),
          hash,
          blockNumber: receipt.blockNumber,
          endpoint: sentVia.name,
        };
      }

      // No block contains it yet. If the account has already moved past this
      // nonce, a competing transaction was included in its place.
      const used = await run((c) => c.getTransactionCount({ address: tx.from, blockTag: "latest" }));
      if (used.value > tx.nonce) {
        const late = await run((c) => findReceipt(c, hash));
        if (!late.value) {
          return {
            outcome: "REJECTED",
            stage: "not-included",
            reason: "a conflicting transaction from the same account was included instead",
            hash,
            blockNumber: null,
            endpoint: sentVia.name,
          };
        }
        continue;
      }
      await sleep(pollMs);
    }
    return {
      outcome: "FAILED",
      reason: `not included in a block within ${Math.round(timeoutMs / 1000)} s; it may still be pending`,
      hash,
    };
  } catch (error) {
    return { outcome: "FAILED", reason: describeError(error), hash: tx.hash };
  }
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
): Promise<Outcome> {
  try {
    const { value: raw } = await withFailover(registry, endpoints, async (client) => {
      // The gas a payment needs depends on the network and on whether the
      // recipient account is new, so it is asked for, never assumed.
      const [nonce, fees, gas] = await Promise.all([
        client.getTransactionCount({ address: account.address, blockTag: "pending" }),
        client.estimateFeesPerGas(),
        client.estimateGas({ account: account.address, to, value }),
      ]);
      return account.signTransaction({
        chainId: registry.chain.id,
        type: "eip1559",
        to,
        value,
        nonce,
        gas: (gas * 13n) / 10n,
        maxFeePerGas: fees.maxFeePerGas,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      });
    });
    const hash = keccak256(raw);
    const sent = await withFailover(registry, endpoints, (c) =>
      c.sendRawTransaction({ serializedTransaction: raw }),
    );
    const receipt = await clientFor(registry, sent.endpoint).waitForTransactionReceipt({
      hash,
      pollingInterval: registry.chain.id === 31337 ? 100 : 3_000,
      timeout: 240_000,
    });
    if (receipt.status !== "success") {
      return { outcome: "FAILED", reason: "the payment was not carried out", hash };
    }
    return { outcome: "SUCCESS", hash, blockNumber: receipt.blockNumber, endpoint: sent.endpoint.name };
  } catch (error) {
    return { outcome: "FAILED", reason: describeError(error), hash: null };
  }
}
