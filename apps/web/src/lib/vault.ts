// How the users' keys are kept in the browser. Each key is encrypted with its
// own user's password (AES-GCM, with a key derived from the password by
// PBKDF2), so the browser's storage holds only ciphertext and public
// addresses. A key is decrypted into memory only when its user types the
// password, and is gone on reload.
import { type Address, type Hex, getAddress, isAddress } from "viem";
import { type Addresses, LOCAL_ISSUER_KEY, ROLES, type Role, accountFromKey, parsePrivateKey } from "./identities.ts";

export const ITERATIONS = 600_000;

export type ProtectedKey = {
  address: Address;
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number; salt: string };
  cipher: { name: "AES-GCM"; iv: string };
  ciphertext: string;
};
// Keys stored before passwords existed, or the public local test key.
export type PlainKey = { address: Address; plain: Hex };
export type StoredKey = ProtectedKey | PlainKey;
export type Vault = Partial<Record<Role, StoredKey>>;

export const isProtected = (stored: StoredKey): stored is ProtectedKey => "ciphertext" in stored;

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

async function aesKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function protectKey(key: Hex, password: string, iterations = ITERATIONS): Promise<ProtectedKey> {
  if (password.length === 0) throw new Error("Choose a password.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aes = await aesKey(password, salt, iterations);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, new TextEncoder().encode(key));
  return {
    address: accountFromKey(key).address,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: toBase64(salt) },
    cipher: { name: "AES-GCM", iv: toBase64(iv) },
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  };
}

export async function unlockKey(stored: StoredKey, password: string): Promise<Hex> {
  if (!isProtected(stored)) return stored.plain;
  let key: Hex;
  try {
    const aes = await aesKey(password, fromBase64(stored.kdf.salt), stored.kdf.iterations);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(stored.cipher.iv) }, aes, fromBase64(stored.ciphertext));
    key = parsePrivateKey(new TextDecoder().decode(plain));
  } catch {
    throw new Error("Wrong password.");
  }
  if (accountFromKey(key).address !== stored.address) throw new Error("This stored key is damaged.");
  return key;
}

function sanitizeEntry(value: unknown): StoredKey | null {
  // Before passwords, a key was stored as a bare hex string.
  if (typeof value === "string") {
    try {
      const plain = parsePrivateKey(value);
      return { address: accountFromKey(plain).address, plain };
    } catch {
      return null;
    }
  }
  if (value === null || typeof value !== "object") return null;
  const entry = value as Partial<ProtectedKey & PlainKey>;
  if (typeof entry.plain === "string") return sanitizeEntry(entry.plain);
  if (
    typeof entry.address === "string" &&
    isAddress(entry.address) &&
    typeof entry.ciphertext === "string" &&
    typeof entry.cipher?.iv === "string" &&
    typeof entry.kdf?.salt === "string" &&
    Number.isInteger(entry.kdf?.iterations) &&
    entry.kdf!.iterations > 0
  ) {
    return {
      address: getAddress(entry.address),
      kdf: { name: "PBKDF2", hash: "SHA-256", iterations: entry.kdf!.iterations, salt: entry.kdf!.salt },
      cipher: { name: "AES-GCM", iv: entry.cipher!.iv },
      ciphertext: entry.ciphertext,
    };
  }
  return null;
}

export function sanitizeVault(value: unknown): Vault {
  const vault: Vault = {};
  if (value === null || typeof value !== "object") return vault;
  for (const role of ROLES) {
    const entry = sanitizeEntry((value as Record<string, unknown>)[role]);
    if (entry) vault[role] = entry;
  }
  return vault;
}

export function addressesOf(vault: Vault): Addresses {
  return Object.fromEntries(ROLES.flatMap((role) => (vault[role] ? [[role, vault[role].address]] : [])));
}

// Key files. Version 2 holds the stored keys as they are, each still locked by
// its own user's password. Version 1 (one password for all keys) still loads.
export const FILE_FORMAT = "asset-registry-keys";

export function vaultFile(vault: Vault): string {
  // The local test Issuer's key is public anyway.
  const unprotected = ROLES.filter((role) => {
    const stored = vault[role];
    return stored && !isProtected(stored) && stored.plain !== LOCAL_ISSUER_KEY;
  });
  if (unprotected.length > 0) throw new Error(`Set a password for ${unprotected.join(", ")} first.`);
  if (ROLES.every((role) => !vault[role])) throw new Error("There are no keys to save.");
  return `${JSON.stringify({ format: FILE_FORMAT, version: 2, keys: vault }, null, 2)}\n`;
}

export class FilePasswordNeeded extends Error {
  constructor() {
    super("This older key file is locked with one password for all keys. Enter it.");
  }
}

export async function readVaultFile(text: string, filePassword?: string): Promise<Vault> {
  let file: { format?: unknown; version?: unknown; keys?: unknown; kdf?: { salt: string; iterations: number }; cipher?: { iv: string }; ciphertext?: string };
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error("This is not a key file.");
  }
  if (file?.format !== FILE_FORMAT) throw new Error("This is not a key file.");
  if (file.version === 2) return sanitizeVault(file.keys);
  if (file.version !== 1 || typeof file.ciphertext !== "string" || !file.kdf || !file.cipher) {
    throw new Error(`This key file has version ${String(file.version)}, which this app cannot read.`);
  }
  if (!filePassword) throw new FilePasswordNeeded();
  let plain: ArrayBuffer;
  try {
    const aes = await aesKey(filePassword, fromBase64(file.kdf.salt), file.kdf.iterations);
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(file.cipher.iv) }, aes, fromBase64(file.ciphertext));
  } catch {
    throw new Error("Wrong password, or the file is damaged.");
  }
  // The keys come back without passwords; each user then sets their own.
  return sanitizeVault(JSON.parse(new TextDecoder().decode(plain)));
}
