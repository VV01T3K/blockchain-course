import { describe, expect, test } from "bun:test";
import { decryptKeys, encryptKeys } from "../src/lib/keyBackup.ts";
import { addressOf, withNewKeys } from "../src/lib/identities.ts";

const keys = withNewKeys({}, ["Issuer", "Alice", "Bob", "Charlie"]);

describe("key backup file", () => {
  test("keys saved with a password load back unchanged", async () => {
    const file = await encryptKeys(keys, "correct horse");
    expect(await decryptKeys(file, "correct horse")).toEqual(keys);
  });

  test("the file holds no key in readable form, only public addresses", async () => {
    const file = await encryptKeys(keys, "correct horse");
    for (const key of Object.values(keys)) expect(file).not.toContain(key.slice(2));
    expect(JSON.parse(file).addresses.Alice).toBe(addressOf(keys, "Alice"));
  });

  test("a wrong password is refused", async () => {
    const file = await encryptKeys(keys, "correct horse");
    await expect(decryptKeys(file, "wrong")).rejects.toThrow("Wrong password");
  });

  test("a changed file is refused", async () => {
    const file = JSON.parse(await encryptKeys(keys, "correct horse"));
    const bytes = atob(file.ciphertext);
    file.ciphertext = btoa(String.fromCharCode(bytes.charCodeAt(0) ^ 1) + bytes.slice(1));
    await expect(decryptKeys(JSON.stringify(file), "correct horse")).rejects.toThrow("Wrong password");
  });

  test("a file that is not a key backup is refused", async () => {
    await expect(decryptKeys("{}", "x")).rejects.toThrow("not a key backup file");
    await expect(decryptKeys("not json", "x")).rejects.toThrow("not a key backup file");
  });

  test("an empty password or no keys cannot be saved", async () => {
    await expect(encryptKeys(keys, "")).rejects.toThrow("password");
    await expect(encryptKeys({}, "pw")).rejects.toThrow("no keys");
  });
});
