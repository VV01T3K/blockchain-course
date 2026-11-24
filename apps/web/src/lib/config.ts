/**
 * What the app is connected to: the endpoints from .env and the contract
 * address recorded by the deploy script.
 */
import {
  type Deployment,
  PUBLIC_SEPOLIA_RPC,
  SUPPORTED_CHAINS,
  rpcUrlsFromEnv,
} from "@blockchain-course/contracts";
import { createPublicClient, http } from "viem";
import { type Endpoint, type Registry, describeError } from "./chain.ts";

export type { Deployment };

const deployments = Object.values(
  import.meta.glob<Deployment>("../../../../packages/contracts/deployments/*.json", {
    eager: true,
    import: "default",
  }),
);

function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

/** A label for an endpoint that does not reveal its API key. */
export function endpointHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid URL";
  }
}

/**
 * The endpoints to start with, before any change made in the app: RPC_URLS,
 * RPC_URL, RPC_URL_2 and RPC_URL_3 from .env. With a single remote endpoint,
 * the public Ethereum Sepolia endpoint is added as a second opinion.
 */
export function defaultEndpoints(env: Record<string, string | undefined> = import.meta.env): Endpoint[] {
  const urls = rpcUrlsFromEnv(env);
  if (urls.length === 0) urls.push("http://127.0.0.1:8545");
  if (urls.length === 1 && !isLocalUrl(urls[0]!) && urls[0] !== PUBLIC_SEPOLIA_RPC) {
    urls.push(PUBLIC_SEPOLIA_RPC);
  }
  return urls.map((url, i) => ({
    id: `rpc${i + 1}`,
    name: `RPC ${i + 1}`,
    url,
    enabled: true,
  }));
}

export type EndpointError = { error: string; wrongChain?: true };

export type Connection =
  | { ok: true; registry: Registry; deployment: Deployment; endpointErrors: Record<string, EndpointError> }
  | {
      ok: false;
      error: string;
      /** Why each enabled endpoint could not be used, by endpoint id. */
      endpointErrors: Record<string, EndpointError>;
    };

type Check = { ok: true; registry: Registry; deployment: Deployment } | ({ ok: false } & EndpointError);

async function check(endpoint: Endpoint): Promise<Check> {
  const client = createPublicClient({ transport: http(endpoint.url, { retryCount: 0, timeout: 10_000 }) });
  const chainId = await client.getChainId();
  const chain = SUPPORTED_CHAINS.find((c) => c.id === chainId);
  if (!chain) return { ok: false, error: `serves unsupported chain ${chainId}`, wrongChain: true };

  const deployment = deployments.find((d) => d.chainId === chainId);
  if (!deployment) return { ok: false, error: `no contract is deployed on ${chain.name} yet. Run: bun run deploy` };

  const code = await client.getCode({ address: deployment.address });
  if (!code || code === "0x") {
    return { ok: false, error: `there is no contract at ${deployment.address} on ${chain.name}. Run: bun run deploy` };
  }
  return { ok: true, registry: { chain, address: deployment.address }, deployment };
}

/**
 * Find out which chain the endpoints serve and where the contract is. The
 * first enabled endpoint that serves a supported chain with the contract on
 * it decides; every endpoint's problem is reported by its id.
 */
export async function connect(endpoints: Endpoint[]): Promise<Connection> {
  const enabled = endpoints.filter((e) => e.enabled);
  const checks: Check[] = await Promise.all(
    enabled.map(async (endpoint): Promise<Check> => {
      try {
        return await check(endpoint);
      } catch (error) {
        return { ok: false, error: describeError(error) };
      }
    }),
  );

  const endpointErrors: Record<string, EndpointError> = {};
  enabled.forEach((endpoint, i) => {
    const result = checks[i];
    if (result && !result.ok) {
      endpointErrors[endpoint.id] = result.wrongChain
        ? { error: result.error, wrongChain: true }
        : { error: result.error };
    }
  });

  const found = checks.find((c): c is Extract<Check, { ok: true }> => c.ok);
  if (found) {
    // An endpoint on another chain or contract than the one chosen cannot be used with it.
    enabled.forEach((endpoint, i) => {
      const result = checks[i];
      if (result?.ok && (result.registry.chain.id !== found.registry.chain.id || result.registry.address !== found.registry.address)) {
        endpointErrors[endpoint.id] = {
          error: `serves ${result.registry.chain.name}, not ${found.registry.chain.name}`,
          wrongChain: true,
        };
      }
    });
    return { ...found, endpointErrors };
  }
  if (enabled.length === 0) return { ok: false, error: "No endpoint is enabled.", endpointErrors };
  const problems = enabled.map((e) => `${e.name}: ${endpointErrors[e.id]?.error}`).join("; ");
  return { ok: false, error: `No endpoint can be used. ${problems}`, endpointErrors };
}
