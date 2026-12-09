import { LOCAL_ISSUER_KEY } from "@blockchain-course/contracts";
import { type Address, type Hex, getAddress, isHex } from "viem";
import { type PrivateKeyAccount, generatePrivateKey, privateKeyToAccount } from "viem/accounts";

export { LOCAL_ISSUER_KEY };

export const ROLES = ["Issuer", "Alice", "Bob", "Charlie"] as const;
export type Role = (typeof ROLES)[number];

// Plain keys, held in memory only once their users have unlocked them.
export type KeyStore = Partial<Record<Role, Hex>>;
// Public addresses, known for every account that has a key in this browser.
export type Addresses = Partial<Record<Role, Address>>;

export const KEYS_STORAGE_KEY = "asset-registry:keys";

const accounts = new Map<Hex, PrivateKeyAccount>();

export function accountFromKey(key: Hex): PrivateKeyAccount {
  let account = accounts.get(key);
  if (!account) {
    account = privateKeyToAccount(key);
    accounts.set(key, account);
  }
  return account;
}

export function newPrivateKey(): Hex {
  return generatePrivateKey();
}

export function parsePrivateKey(text: string): Hex {
  const trimmed = text.trim();
  const value = trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
  if (!isHex(value) || value.length !== 66) {
    throw new Error("A private key is 64 hexadecimal characters, optionally starting with 0x.");
  }
  try {
    accountFromKey(value.toLowerCase() as Hex);
  } catch {
    throw new Error("This is not a valid private key: it must be a number between 1 and the curve order.");
  }
  return value.toLowerCase() as Hex;
}

export function addressOf(addresses: Addresses, role: Role): Address | null {
  return addresses[role] ?? null;
}

export function roleOf(addresses: Addresses, address: Address | null): Role | null {
  if (!address) return null;
  const wanted = getAddress(address);
  return ROLES.find((role) => addresses[role] === wanted) ?? null;
}

export function shortAddress(address: Address): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function displayAddress(addresses: Addresses, address: Address | null): string {
  if (!address) return "—";
  const role = roleOf(addresses, address);
  return role ? `${role} (${shortAddress(address)})` : shortAddress(address);
}
