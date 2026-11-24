/**
 * Make sure the repository's .env holds a deployer account, creating one if
 * needed. Prints only the address; the private key never leaves .env.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

// The .env at the repository root, wherever this script is started from.
const ENV_FILE = fileURLToPath(new URL("../../../.env", import.meta.url));
const KEY = "DEPLOYER_PRIVATE_KEY";

const existing = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
const pattern = new RegExp(`^${KEY}=(.*)$`, "m");
const current = pattern.exec(existing)?.[1]?.trim() || process.env[KEY]?.trim();

if (current) {
  if (!isHex(current) || current.length !== 66) {
    throw new Error(`${KEY} in ${ENV_FILE} must be a 32-byte hex string starting with 0x.`);
  }
  console.log(`Deployer account already set: ${privateKeyToAccount(current).address}`);
} else {
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);

  const line = `${KEY}=${privateKey}`;
  const updated = pattern.test(existing)
    ? existing.replace(pattern, line)
    : `${existing}${existing === "" || existing.endsWith("\n") ? "" : "\n"}${line}\n`;
  writeFileSync(ENV_FILE, updated);
  // Readable by the current user only.
  chmodSync(ENV_FILE, 0o600);

  console.log(`Created a new deployer account: ${account.address}`);
  console.log(`Its private key was saved to ${ENV_FILE}.`);
}
console.log("Send test ETH to this address before deploying to Ethereum Sepolia.");
