/**
 * Test helper: a real local chain served over HTTP, as the app would see it.
 */
import { join } from "node:path";
import { type Address, type Hex, createTestClient, createWalletClient, http, parseEther, publicActions } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";
import artifact from "../../../packages/contracts/artifacts/contracts/AssetRegistry.sol/AssetRegistry.json" with { type: "json" };
import type { Endpoint, Registry } from "../src/lib/chain.ts";

const CONTRACTS_DIR = join(import.meta.dir, "..", "..", "..", "packages", "contracts");

/** Hardhat's first built-in account. Public knowledge; local chains only. */
const DEV_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

export async function startLocalChain() {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const url = `http://127.0.0.1:${port}`;
  const child = Bun.spawn(["bun", "--bun", "hardhat", "node", "--port", String(port)], {
    cwd: CONTRACTS_DIR,
    stdout: "ignore",
    stderr: "ignore",
  });

  const issuer = privateKeyToAccount(DEV_KEY);
  const admin = createTestClient({ chain: hardhat, mode: "hardhat", transport: http(url) }).extend(
    publicActions,
  );
  const wallet = createWalletClient({ account: issuer, chain: hardhat, transport: http(url) });

  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      await admin.getChainId();
      break;
    } catch {
      if (Date.now() > deadline) throw new Error("local chain did not start");
      await Bun.sleep(100);
    }
  }

  const endpoint = (id: string, endpointUrl = url): Endpoint => ({
    id,
    name: id,
    url: endpointUrl,
    enabled: true,
  });

  return {
    url,
    admin,
    issuer,
    endpoint,
    /** An endpoint nothing listens on. */
    deadEndpoint: (id = "dead") => endpoint(id, "http://127.0.0.1:1"),
    /** Deploy a fresh, empty registry. */
    async deploy(): Promise<Registry> {
      const hash = await wallet.deployContract({
        abi: artifact.abi,
        bytecode: artifact.bytecode as Hex,
      });
      const receipt = await admin.waitForTransactionReceipt({ hash, pollingInterval: 50 });
      return { chain: hardhat, address: receipt.contractAddress as Address };
    },
    /** A new account with its own key and some ETH for fees. */
    async newUser() {
      const account = privateKeyToAccount(generatePrivateKey());
      await admin.setBalance({ address: account.address, value: parseEther("1") });
      return account;
    },
    stop() {
      child.kill();
    },
  };
}
