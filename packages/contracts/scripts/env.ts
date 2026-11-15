import { type Chain, type Hex, createPublicClient, http, isHex } from "viem";
import { hardhat, sepolia } from "viem/chains";

/** Chains this project can deploy to. */
const SUPPORTED_CHAINS: Chain[] = [sepolia, hardhat];

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is not set. Copy .env.example to .env and fill it in.`);
  }
  return value;
}

export function requirePrivateKey(name: string): Hex {
  const value = requireEnv(name);
  if (!isHex(value) || value.length !== 66) {
    throw new Error(`${name} must be a 32-byte hex string starting with 0x.`);
  }
  return value;
}

/** Ask the endpoint which chain it serves, and refuse unknown ones. */
export async function detectChain(rpcUrl: string): Promise<Chain> {
  const chainId = await createPublicClient({ transport: http(rpcUrl) }).getChainId();
  const chain = SUPPORTED_CHAINS.find((c) => c.id === chainId);
  if (!chain) {
    const known = SUPPORTED_CHAINS.map((c) => `${c.name} (${c.id})`).join(", ");
    throw new Error(`RPC_URL serves chain ${chainId}, which is not supported. Supported: ${known}.`);
  }
  return chain;
}
