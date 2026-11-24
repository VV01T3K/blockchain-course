import type { Address, Chain, Hex } from "viem";
import { hardhat, sepolia } from "viem/chains";

export { assetRegistryAbi, assetRegistryBytecode } from "./abi.ts";

export const AssetStatus = { NONE: 0, ACTIVE: 1, REDEEMED: 2 } as const;

export const OperationType = { ISSUE: 0, TRANSFER: 1, REDEEM: 2 } as const;

export const SUPPORTED_CHAINS: readonly Chain[] = [
  { ...sepolia, name: "Ethereum Sepolia" },
  hardhat,
];

export const PUBLIC_SEPOLIA_RPC = "https://ethereum-sepolia-rpc.publicnode.com";

export const LOCAL_ISSUER_KEY: Hex =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

export type Deployment = {
  chainId: number;
  chainName: string;
  address: Address;
  issuer: Address;
  transactionHash: Hex;
  blockNumber: number;
  deployedAt: string;
};

export function rpcUrlsFromEnv(env: Record<string, string | undefined>): string[] {
  const listed = (env.RPC_URLS ?? "").split(",");
  const single = [env.RPC_URL, env.RPC_URL_2, env.RPC_URL_3];
  const urls = [...listed, ...single].map((url) => url?.trim() ?? "").filter(Boolean);
  return [...new Set(urls)];
}

export function uuidToAssetId(uuid: string): Hex {
  const hex = uuid.trim().toLowerCase().replaceAll("-", "").replace(/^0x/, "");
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error(`"${uuid}" is not a UUID.`);
  return `0x${hex}`;
}

export function assetIdToUuid(assetId: Hex): string {
  const h = assetId.slice(2).toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
