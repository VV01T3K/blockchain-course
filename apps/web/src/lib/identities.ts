/**
 * The people using the app. Each has a private key that is created in this
 * browser and stored only in this browser's local storage.
 */
import { type Address, type Hex, getAddress, isHex } from "viem";
import { type PrivateKeyAccount, generatePrivateKey, privateKeyToAccount } from "viem/accounts";

export const ROLES = ["Issuer", "Alice", "Bob", "Charlie"] as const;
export type Role = (typeof ROLES)[number];

/** Role name to private key. The storage key in the browser is `asset-registry:keys`. */
export type KeyStore = Partial<Record<Role, Hex>>;

export const KEYS_STORAGE_KEY = "asset-registry:keys";

/** Hardhat's first built-in account: the issuer on a local simulated chain. */
export const LOCAL_ISSUER_KEY: Hex =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

export function parsePrivateKey(text: string): Hex {
  const trimmed = text.trim();
  const value = trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
  if (!isHex(value) || value.length !== 66) {
    throw new Error("A private key is 64 hexadecimal characters, optionally starting with 0x.");
  }
  return value;
}

export function accountOf(keys: KeyStore, role: Role): PrivateKeyAccount | null {
  const key = keys[role];
  return key ? privateKeyToAccount(key) : null;
}

export function addressOf(keys: KeyStore, role: Role): Address | null {
  return accountOf(keys, role)?.address ?? null;
}

export function withNewKeys(keys: KeyStore, roles: readonly Role[]): KeyStore {
  const next = { ...keys };
  for (const role of roles) next[role] ??= generatePrivateKey();
  return next;
}

/** The role that owns an address, if it is one of ours. */
export function roleOf(keys: KeyStore, address: Address | null): Role | null {
  if (!address) return null;
  return ROLES.find((role) => addressOf(keys, role) === getAddress(address)) ?? null;
}

export function shortAddress(address: Address): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** "Alice (0x1234…abcd)" for a known address, the short address otherwise. */
export function displayAddress(keys: KeyStore, address: Address | null): string {
  if (!address) return "—";
  const role = roleOf(keys, address);
  return role ? `${role} (${shortAddress(address)})` : shortAddress(address);
}
