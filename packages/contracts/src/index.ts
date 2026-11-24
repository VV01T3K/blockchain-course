/**
 * What the CLI scripts and the web app share about the contract: its ABI and
 * bytecode, the values of its enums, the chains it runs on and how asset ids
 * are written.
 */
import type { Address, Chain, Hex } from "viem";
import { hardhat, sepolia } from "viem/chains";

export { assetRegistryAbi, assetRegistryBytecode } from "./abi.ts";

/** Values of the contract's `Status` enum. */
export const AssetStatus = { NONE: 0, ACTIVE: 1, REDEEMED: 2 } as const;

/** Values of the contract's `OperationType` enum. */
export const OperationType = { ISSUE: 0, TRANSFER: 1, REDEEM: 2 } as const;

/** Chains this project can be deployed to. */
export const SUPPORTED_CHAINS: readonly Chain[] = [
  { ...sepolia, name: "Ethereum Sepolia" },
  hardhat,
];

/** A public Ethereum Sepolia endpoint that needs no API key, used as a second opinion. */
export const PUBLIC_SEPOLIA_RPC = "https://ethereum-sepolia-rpc.publicnode.com";

/** Hardhat's first built-in account: the issuer on a local simulated chain. Public knowledge. */
export const LOCAL_ISSUER_KEY: Hex =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

/** What scripts/deploy.ts records in deployments/<chainId>.json. */
export type Deployment = {
  chainId: number;
  chainName: string;
  address: Address;
  issuer: Address;
  transactionHash: Hex;
  blockNumber: number;
  deployedAt: string;
};

/**
 * The endpoint URLs configured in the environment, in order and without
 * duplicates: the comma-separated `RPC_URLS`, then `RPC_URL`, `RPC_URL_2`
 * and `RPC_URL_3`.
 */
export function rpcUrlsFromEnv(env: Record<string, string | undefined>): string[] {
  const listed = (env.RPC_URLS ?? "").split(",");
  const single = [env.RPC_URL, env.RPC_URL_2, env.RPC_URL_3];
  const urls = [...listed, ...single].map((url) => url?.trim() ?? "").filter(Boolean);
  return [...new Set(urls)];
}

/** Convert a UUID string to the 16-byte value the contract uses. */
export function uuidToAssetId(uuid: string): Hex {
  const hex = uuid.trim().toLowerCase().replaceAll("-", "").replace(/^0x/, "");
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error(`"${uuid}" is not a UUID.`);
  return `0x${hex}`;
}

/** Convert the contract's 16-byte asset id back to a UUID string. */
export function assetIdToUuid(assetId: Hex): string {
  const h = assetId.slice(2).toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
