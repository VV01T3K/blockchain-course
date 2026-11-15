import { type Address, type Hex, formatEther } from "viem";
import { type Asset, type Operation, type Outcome, type Registry, assetIdToUuid } from "./chain.ts";
import { type KeyStore, displayAddress } from "./identities.ts";

export function assetName(asset: Pick<Asset, "id" | "label">): string {
  return asset.label || assetIdToUuid(asset.id).slice(0, 8);
}

export function formatEth(value: bigint | null | undefined): string {
  if (value === null || value === undefined) return "…";
  const [whole, fraction = ""] = formatEther(value).split(".");
  return `${whole}.${fraction.padEnd(5, "0").slice(0, 5)} ETH`;
}

export function shortHash(hash: Hex): string {
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

export function explorerLink(registry: Registry, kind: "tx" | "address", value: string): string | null {
  const base = registry.chain.blockExplorers?.default.url;
  return base ? `${base}/${kind}/${value}` : null;
}

/** "TRANSFER A1 → Bob (0x12…ab)" */
export function describeOperation(
  operation: Operation,
  assets: Asset[],
  keys: KeyStore,
): string {
  const asset = assets.find((a) => a.id === operation.assetId);
  const name = asset ? assetName(asset) : operation.kind === "issue" ? operation.label : assetIdToUuid(operation.assetId).slice(0, 8);
  const to = (address: Address) => displayAddress(keys, address);
  switch (operation.kind) {
    case "issue":
      return `ISSUE ${name} → ${to(operation.to)}`;
    case "transfer":
      return `TRANSFER ${name} → ${to(operation.to)}`;
    case "redeem":
      return `REDEEM ${name}`;
  }
}

/** One sentence saying what happened to an operation. */
export function describeOutcome(outcome: Outcome): string {
  switch (outcome.outcome) {
    case "SUCCESS":
      return `included in block ${outcome.blockNumber}, sent via ${outcome.endpoint}`;
    case "FAILED":
      return outcome.reason;
    case "REJECTED":
      switch (outcome.stage) {
        case "refused":
          return `refused by ${outcome.endpoint || "the endpoint"}: ${outcome.reason}`;
        case "reverted":
          return `cancelled by the contract in block ${outcome.blockNumber}: ${outcome.reason}`;
        case "not-included":
          return `not included in the chain: ${outcome.reason}`;
      }
  }
}

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour12: false });
}
