import { LOCAL_ISSUER_KEY } from "@blockchain-course/contracts";
import { type Address, type Hex, getAddress, isHex } from "viem";
import { type PrivateKeyAccount, generatePrivateKey, privateKeyToAccount } from "viem/accounts";

export { LOCAL_ISSUER_KEY };

export const ROLES = ["Issuer", "Alice", "Bob", "Charlie"] as const;
export type Role = (typeof ROLES)[number];

export type KeyStore = Partial<Record<Role, Hex>>;

export const KEYS_STORAGE_KEY = "asset-registry:keys";

const accounts = new Map<Hex, PrivateKeyAccount>();

function accountFor(key: Hex): PrivateKeyAccount {
  let account = accounts.get(key);
  if (!account) {
    account = privateKeyToAccount(key);
    accounts.set(key, account);
  }
  return account;
}

export function parsePrivateKey(text: string): Hex {
  const trimmed = text.trim();
  const value = trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
  if (!isHex(value) || value.length !== 66) {
    throw new Error("A private key is 64 hexadecimal characters, optionally starting with 0x.");
  }
  try {
    accountFor(value.toLowerCase() as Hex);
  } catch {
    throw new Error("This is not a valid private key: it must be a number between 1 and the curve order.");
  }
  return value.toLowerCase() as Hex;
}

export function sanitizeKeyStore(value: unknown): KeyStore {
  const keys: KeyStore = {};
  if (value === null || typeof value !== "object") return keys;
  for (const role of ROLES) {
    const key = (value as Record<string, unknown>)[role];
    if (typeof key !== "string") continue;
    try {
      keys[role] = parsePrivateKey(key);
    } catch {
    }
  }
  return keys;
}

export function accountOf(keys: KeyStore, role: Role): PrivateKeyAccount | null {
  const key = keys[role];
  return key ? accountFor(key) : null;
}

export function addressOf(keys: KeyStore, role: Role): Address | null {
  return accountOf(keys, role)?.address ?? null;
}

export function withNewKeys(keys: KeyStore, roles: readonly Role[]): KeyStore {
  const next = { ...keys };
  for (const role of roles) next[role] ??= generatePrivateKey();
  return next;
}

export function roleOf(keys: KeyStore, address: Address | null): Role | null {
  if (!address) return null;
  const wanted = getAddress(address);
  return ROLES.find((role) => addressOf(keys, role) === wanted) ?? null;
}

export function shortAddress(address: Address): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function displayAddress(keys: KeyStore, address: Address | null): string {
  if (!address) return "—";
  const role = roleOf(keys, address);
  return role ? `${role} (${shortAddress(address)})` : shortAddress(address);
}
