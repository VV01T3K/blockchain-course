/**
 * Test helpers: a real local chain served over HTTP, as the app would see it,
 * and a proxy in front of it that can misbehave the way public endpoints do.
 */
import { join } from "node:path";
import { LOCAL_ISSUER_KEY, assetRegistryAbi, assetRegistryBytecode } from "@blockchain-course/contracts";
import { type Address, createPublicClient, createTestClient, createWalletClient, http, parseEther, publicActions } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";
import type { Endpoint, Registry } from "../src/lib/chain.ts";

const CONTRACTS_DIR = join(import.meta.dir, "..", "..", "..", "packages", "contracts");

/** An endpoint nothing listens on. */
export const DEAD_URL = "http://127.0.0.1:1";

export function endpointAt(id: string, url: string): Endpoint {
  return { id, name: id, url, enabled: true };
}

/** Wait until `check` returns true, polling every `ms`. */
export async function waitUntil(check: () => Promise<boolean>, what: string, timeoutMs = 10_000, ms = 20) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(ms);
  }
}

/** Start `hardhat node` on a free port, trying another port if the chosen one is taken. */
async function spawnNode(): Promise<{ url: string; child: Bun.Subprocess }> {
  for (let attempt = 1; ; attempt++) {
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    const url = `http://127.0.0.1:${port}`;
    const child = Bun.spawn(["bun", "--bun", "hardhat", "node", "--port", String(port)], {
      cwd: CONTRACTS_DIR,
      stdout: "ignore",
      stderr: "ignore",
    });
    const probe = createPublicClient({ transport: http(url, { retryCount: 0 }) });
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        await probe.getChainId();
        return { url, child };
      } catch {
        // Not up yet, or the port belongs to something else.
      }
      // Exited early: most likely the port was in use. Try another one.
      if (child.exitCode !== null || child.signalCode !== null) break;
      if (Date.now() > deadline) {
        child.kill();
        throw new Error("local chain did not start within 30 s");
      }
      await Bun.sleep(100);
    }
    if (attempt >= 5) throw new Error(`local chain exited on start ${attempt} times`);
  }
}

export async function startLocalChain() {
  const { url, child } = await spawnNode();

  const issuer = privateKeyToAccount(LOCAL_ISSUER_KEY);
  const admin = createTestClient({ chain: hardhat, mode: "hardhat", transport: http(url) }).extend(publicActions);
  const wallet = createWalletClient({ account: issuer, chain: hardhat, transport: http(url) });

  return {
    url,
    admin,
    issuer,
    endpoint: (id: string, endpointUrl = url) => endpointAt(id, endpointUrl),
    deadEndpoint: (id = "dead") => endpointAt(id, DEAD_URL),
    /** Deploy a fresh, empty registry. */
    async deploy(): Promise<Registry & { blockNumber: bigint }> {
      const hash = await wallet.deployContract({ abi: assetRegistryAbi, bytecode: assetRegistryBytecode });
      const receipt = await admin.waitForTransactionReceipt({ hash, pollingInterval: 50 });
      return { chain: hardhat, address: receipt.contractAddress as Address, blockNumber: receipt.blockNumber };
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

// ---------------------------------------------------------------- proxy

export type RpcCall = { jsonrpc: "2.0"; id: number | string; method: string; params?: unknown[] };

/** Decides what to do with one request: answer it itself, or return undefined to pass it on. */
export type ProxyHandler = (
  call: RpcCall,
  forward: (call: RpcCall) => Promise<{ result?: unknown; error?: unknown }>,
) => Response | Promise<Response | undefined> | undefined;

/** A JSON-RPC error answer, as a rate-limited or broken node gives it. */
export function rpcError(call: RpcCall, code: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: call.id, error: { code, message } });
}

export function rpcResult(call: RpcCall, result: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id: call.id, result });
}

/**
 * An HTTP endpoint in front of `target` that counts requests per method and
 * lets a test change answers, e.g. rate limits, 502s, another chain id or a
 * final block that lags behind.
 */
export function startProxy(target: string) {
  const counts = new Map<string, number>();
  let handler: ProxyHandler | null = null;

  const forward = async (call: RpcCall) => {
    const response = await fetch(target, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(call),
    });
    return (await response.json()) as { result?: unknown; error?: unknown };
  };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const call = (await request.json()) as RpcCall;
      counts.set(call.method, (counts.get(call.method) ?? 0) + 1);
      const answer = await handler?.(call, forward);
      if (answer) return answer;
      return Response.json({ jsonrpc: "2.0", id: call.id, ...(await forward(call)) });
    },
  });
  const url = `http://127.0.0.1:${server.port}`;

  return {
    url,
    endpoint: (id: string) => endpointAt(id, url),
    /** Requests seen for one method, or for all of them. */
    requests: (method?: string) =>
      method ? (counts.get(method) ?? 0) : [...counts.values()].reduce((a, b) => a + b, 0),
    /** Replace the behavior; null passes everything through. Also resets the counts. */
    handle(next: ProxyHandler | null) {
      handler = next;
      counts.clear();
    },
    stop() {
      server.stop(true);
    },
  };
}
