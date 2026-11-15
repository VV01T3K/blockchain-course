export { assetRegistryAbi } from "./abi.ts";

/** Values of the contract's `Status` enum. */
export const AssetStatus = { NONE: 0, ACTIVE: 1, REDEEMED: 2 } as const;

/** Values of the contract's `OperationType` enum. */
export const OperationType = { ISSUE: 0, TRANSFER: 1, REDEEM: 2 } as const;
