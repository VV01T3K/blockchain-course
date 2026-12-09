import { describe, expect, test } from "bun:test";
import { accountFromKey, newPrivateKey } from "../src/lib/identities.ts";
import {
  FILE_FORMAT,
  FilePasswordNeeded,
  addressesOf,
  isProtected,
  protectKey,
  readVaultFile,
  sanitizeVault,
  unlockKey,
  vaultFile,
} from "../src/lib/vault.ts";

// Few rounds keep the tests fast; the app uses ITERATIONS.
const ROUNDS = 1_000;
const aliceKey = newPrivateKey();
const bobKey = newPrivateKey();

describe("keys protected by their user's password", () => {
  test("a key unlocks with its user's password", async () => {
    const stored = await protectKey(aliceKey, "alice-pw", ROUNDS);
    expect(stored.address).toBe(accountFromKey(aliceKey).address);
    expect(await unlockKey(stored, "alice-pw")).toBe(aliceKey);
  });

  test("another user's password does not unlock it", async () => {
    const stored = await protectKey(aliceKey, "alice-pw", ROUNDS);
    await expect(unlockKey(stored, "bob-pw")).rejects.toThrow("Wrong password");
  });

  test("what is stored holds no readable key", async () => {
    const stored = await protectKey(aliceKey, "alice-pw", ROUNDS);
    expect(JSON.stringify(stored)).not.toContain(aliceKey.slice(2));
  });

  test("a stored key whose address was swapped is refused", async () => {
    const stored = await protectKey(aliceKey, "alice-pw", ROUNDS);
    const swapped = { ...stored, address: accountFromKey(bobKey).address };
    await expect(unlockKey(swapped, "alice-pw")).rejects.toThrow("damaged");
  });

  test("an empty password is refused", async () => {
    await expect(protectKey(aliceKey, "", ROUNDS)).rejects.toThrow("password");
  });
});

describe("stored vault", () => {
  test("keys stored before passwords load as unprotected, damaged entries are dropped", async () => {
    const protectedBob = await protectKey(bobKey, "bob-pw", ROUNDS);
    const vault = sanitizeVault({ Alice: aliceKey, Bob: protectedBob, Charlie: `0x${"0".repeat(64)}`, Mallory: aliceKey });
    expect(Object.keys(vault).sort()).toEqual(["Alice", "Bob"]);
    expect(isProtected(vault.Alice!)).toBe(false);
    expect(isProtected(vault.Bob!)).toBe(true);
    expect(addressesOf(vault)).toEqual({ Alice: accountFromKey(aliceKey).address, Bob: protectedBob.address });
    expect(sanitizeVault("nonsense")).toEqual({});
  });
});

describe("key files", () => {
  test("a saved file loads back, still locked by each user's password", async () => {
    const vault = { Alice: await protectKey(aliceKey, "alice-pw", ROUNDS), Bob: await protectKey(bobKey, "bob-pw", ROUNDS) };
    const loaded = await readVaultFile(vaultFile(vault));
    expect(loaded).toEqual(vault);
    expect(await unlockKey(loaded.Bob!, "bob-pw")).toBe(bobKey);
  });

  test("a vault with an unprotected key cannot be saved", () => {
    expect(() => vaultFile(sanitizeVault({ Alice: aliceKey }))).toThrow("Set a password for Alice");
  });

  test("an older file with one password for all keys still loads, then needs passwords", async () => {
    // Version 1 of the file, as the app wrote it before per-user passwords.
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const material = await crypto.subtle.importKey("raw", new TextEncoder().encode("file-pw"), "PBKDF2", false, ["deriveKey"]);
    const aes = await crypto.subtle.deriveKey(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: ROUNDS },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt"],
    );
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, new TextEncoder().encode(JSON.stringify({ Alice: aliceKey })));
    const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
    const file = JSON.stringify({
      format: FILE_FORMAT,
      version: 1,
      addresses: {},
      kdf: { name: "PBKDF2", hash: "SHA-256", iterations: ROUNDS, salt: b64(salt) },
      cipher: { name: "AES-GCM", iv: b64(iv) },
      ciphertext: b64(new Uint8Array(ciphertext)),
    });

    await expect(readVaultFile(file)).rejects.toBeInstanceOf(FilePasswordNeeded);
    await expect(readVaultFile(file, "wrong")).rejects.toThrow("Wrong password");
    const loaded = await readVaultFile(file, "file-pw");
    expect(loaded.Alice).toEqual({ address: accountFromKey(aliceKey).address, plain: aliceKey });
  });

  test("a file that is not a key file is refused", async () => {
    await expect(readVaultFile("{}")).rejects.toThrow("not a key file");
    await expect(readVaultFile("not json")).rejects.toThrow("not a key file");
  });
});
