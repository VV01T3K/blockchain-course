/**
 * What the app is connected to: the endpoints from .env and the contract
 * address recorded by the deploy script.
 */
import { type Address, type Chain, createPublicClient, http } from "viem";
import { hardhat, sepolia } from "viem/chains";
import { type Endpoint, type Registry, describeError } from "./chain.ts";

const CHAINS: Chain[] = [sepolia, hardhat];

type Deployment = { chainId: number; address: Address; issuer: Address; blockNumber: number };

const deployments = Object.values(
  import.meta.glob<Deployment>("../../../../packages/contracts/deployments/*.json", {
    eager: true,
    import: "default",
  }),
);

const isLocal = (url: string) => /\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url);

/** A label for an endpoint that does not reveal its API key. */
export function endpointHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid URL";
  }
}

/** The endpoints to start with, before any change made in the app. */
export function defaultEndpoints(): Endpoint[] {
  const first = (import.meta.env.RPC_URL as string | undefined)?.trim() || "http://127.0.0.1:8545";
  const second =
    (import.meta.env.RPC_URL_2 as string | undefined)?.trim() ||
    // A local chain has one server; reach it under its other name.
    (isLocal(first)
      ? first.replace("127.0.0.1", "localhost")
      : "https://ethereum-sepolia-rpc.publicnode.com");
  return [
    { id: "rpc1", name: "RPC 1", url: first, enabled: true },
    { id: "rpc2", name: "RPC 2", url: second, enabled: true },
  ];
}

export type Connection =
  | { ok: true; registry: Registry; deployment: Deployment }
  | { ok: false; error: string };

/** Find out which chain the endpoints serve and where the contract is. */
export async function connect(endpoints: Endpoint[]): Promise<Connection> {
  const problems: string[] = [];
  for (const endpoint of endpoints) {
    if (!endpoint.enabled) continue;
    try {
      const client = createPublicClient({
        transport: http(endpoint.url, { retryCount: 0, timeout: 10_000 }),
      });
      const chainId = await client.getChainId();
      const chain = CHAINS.find((c) => c.id === chainId);
      if (!chain) return { ok: false, error: `${endpoint.name} serves unsupported chain ${chainId}.` };

      const deployment = deployments.find((d) => d.chainId === chainId);
      if (!deployment) {
        return { ok: false, error: `No contract is deployed on ${chain.name} yet. Run: bun run deploy` };
      }
      const code = await client.getCode({ address: deployment.address });
      if (!code || code === "0x") {
        return {
          ok: false,
          error: `There is no contract at ${deployment.address} on ${chain.name}. Run: bun run deploy`,
        };
      }
      return { ok: true, registry: { chain, address: deployment.address }, deployment };
    } catch (error) {
      problems.push(`${endpoint.name}: ${describeError(error)}`);
    }
  }
  return {
    ok: false,
    error: problems.length ? `No endpoint is reachable. ${problems.join("; ")}` : "No endpoint is enabled.",
  };
}
