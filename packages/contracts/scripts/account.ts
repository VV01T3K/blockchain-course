/**
 * Make sure .env holds a deployer account, creating one if needed.
 * Prints only the address; the private key never leaves .env.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { requirePrivateKey } from "./env.ts";

const ENV_FILE = ".env";
const KEY = "DEPLOYER_PRIVATE_KEY";

if (process.env[KEY]?.trim()) {
  const account = privateKeyToAccount(requirePrivateKey(KEY));
  console.log(`Deployer account already set: ${account.address}`);
} else {
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);

  const existing = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  const line = `${KEY}=${privateKey}`;
  const pattern = new RegExp(`^${KEY}=.*$`, "m");
  const updated = pattern.test(existing)
    ? existing.replace(pattern, line)
    : `${existing}${existing === "" || existing.endsWith("\n") ? "" : "\n"}${line}\n`;
  writeFileSync(ENV_FILE, updated);
  // Readable by the current user only.
  chmodSync(ENV_FILE, 0o600);

  console.log(`Created a new deployer account: ${account.address}`);
  console.log(`Its private key was saved to ${ENV_FILE}.`);
}
console.log("Send test ETH to this address before deploying to Sepolia.");
