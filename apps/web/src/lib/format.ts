import { type Address, type Hex, formatEther } from "viem";
import { type Asset, type Operation, type Outcome, type Registry, assetIdToUuid } from "./chain.ts";
import { type KeyStore, displayAddress } from "./identities.ts";

/** "a1b2c3d4…": enough of a UUID to tell licenses apart in a list. */
export function shortUuid(assetId: Hex): string {
  return `${assetIdToUuid(assetId).slice(0, 8)}…`;
}

export function assetName(asset: Pick<Asset, "id" | "label">): string {
  return asset.label || shortUuid(asset.id);
}

/** The label to suggest for the next license: A1, A2, … after the highest one in use. */
export function nextLabel(assets: Pick<Asset, "label">[]): string {
  const highest = assets.reduce((max, a) => {
    const match = /^A(\d+)$/.exec(a.label);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `A${highest + 1}`;
}

export function formatEth(value: bigint | null | undefined): string {
  if (value === null || value === undefined) return "…";
  const [whole, fraction = ""] = formatEther(value).split(".");
  return `${whole}.${fraction.padEnd(4, "0").slice(0, 4)} ETH`;
}

export function shortHash(hash: Hex): string {
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

export function explorerLink(registry: Registry, kind: "tx" | "address", value: string): string | null {
  const base = registry.chain.blockExplorers?.default.url;
  return base ? `${base}/${kind}/${value}` : null;
}

/** "TRANSFER A1 to Bob (0x12…ab)" */
export function describeOperation(operation: Operation, assets: Asset[], keys: KeyStore): string {
  const asset = assets.find((a) => a.id === operation.assetId);
  const name = asset ? assetName(asset) : operation.kind === "issue" ? operation.label : shortUuid(operation.assetId);
  const to = (address: Address) => displayAddress(keys, address);
  switch (operation.kind) {
    case "issue":
      return `ISSUE ${name} to ${to(operation.to)}`;
    case "transfer":
      return `TRANSFER ${name} to ${to(operation.to)}`;
    case "redeem":
      return `REDEEM ${name}`;
  }
}

/** One sentence saying what happened to a transaction. */
export function describeOutcome(outcome: Outcome): string {
  switch (outcome.outcome) {
    case "SUCCESS":
      return `Included in block ${outcome.blockNumber}, sent via ${outcome.endpoint}.`;
    case "FAILED":
      return capitalize(outcome.reason);
    case "REJECTED":
      switch (outcome.stage) {
        case "refused":
          return `Refused by ${outcome.endpoint || "the endpoint"}: ${outcome.reason}`;
        case "reverted":
          return `Reverted in block ${outcome.blockNumber}: ${outcome.reason}`;
        case "not-included":
          return `Not included: ${outcome.reason}`;
      }
  }
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour12: false });
}

export function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString([], { hour12: false });
}
