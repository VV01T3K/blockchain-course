// A password-protected backup of the users' keys, as a file the user keeps.
// The keys are encrypted in the browser (AES-GCM, with a key derived from the
// password by PBKDF2), so the file is useless without the password.
import { type Address, type Hex } from "viem";
import { type KeyStore, ROLES, type Role, addressOf, sanitizeKeyStore } from "./identities.ts";

export const BACKUP_FORMAT = "asset-registry-keys";
const VERSION = 1;
const ITERATIONS = 600_000;

type BackupFile = {
  format: typeof BACKUP_FORMAT;
  version: number;
  // Public, so the file shows whose keys it holds without the password.
  addresses: Partial<Record<Role, Address>>;
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number; salt: string };
  cipher: { name: "AES-GCM"; iv: string };
  ciphertext: string;
};

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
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

export async function encryptKeys(keys: KeyStore, password: string): Promise<string> {
  if (password.length === 0) throw new Error("Choose a password for the file.");
  const stored: Partial<Record<Role, Hex>> = {};
  const addresses: Partial<Record<Role, Address>> = {};
  for (const role of ROLES) {
    const key = keys[role];
    if (!key) continue;
    stored[role] = key;
    addresses[role] = addressOf(keys, role)!;
  }
  if (Object.keys(stored).length === 0) throw new Error("There are no keys to save.");

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aes = await deriveKey(password, salt, ITERATIONS);
  const plaintext = new TextEncoder().encode(JSON.stringify(stored));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, plaintext));

  const file: BackupFile = {
    format: BACKUP_FORMAT,
    version: VERSION,
    addresses,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations: ITERATIONS, salt: toBase64(salt) },
    cipher: { name: "AES-GCM", iv: toBase64(iv) },
    ciphertext: toBase64(ciphertext),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

function parseBackup(text: string): BackupFile {
  let file: Partial<BackupFile>;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error("This is not a key backup file.");
  }
  if (file?.format !== BACKUP_FORMAT || typeof file.ciphertext !== "string") {
    throw new Error("This is not a key backup file.");
  }
  if (file.version !== VERSION) throw new Error(`This key file has version ${file.version}; this app reads version ${VERSION}.`);
  return file as BackupFile;
}

export async function decryptKeys(text: string, password: string): Promise<KeyStore> {
  const file = parseBackup(text);
  let plaintext: ArrayBuffer;
  try {
    const aes = await deriveKey(password, fromBase64(file.kdf.salt), file.kdf.iterations);
    plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(file.cipher.iv) }, aes, fromBase64(file.ciphertext));
  } catch {
    throw new Error("Wrong password, or the file is damaged.");
  }
  return sanitizeKeyStore(JSON.parse(new TextDecoder().decode(plaintext)));
}
