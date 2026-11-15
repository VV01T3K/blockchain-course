import type { Address, Chain, Hex } from "viem";
import { hardhat, sepolia } from "viem/chains";

export const AssetStatus = { NONE: 0, ACTIVE: 1, REDEEMED: 2 } as const;

export const OperationType = { ISSUE: 0, TRANSFER: 1, REDEEM: 2 } as const;

export const SUPPORTED_CHAINS: readonly Chain[] = [
  { ...sepolia, name: "Ethereum Sepolia" },
  hardhat,
];

export type Deployment = {
  chainId: number;
  chainName: string;
  address: Address;
  issuer: Address;
  transactionHash: Hex;
  blockNumber: number;
  deployedAt: string;
};
