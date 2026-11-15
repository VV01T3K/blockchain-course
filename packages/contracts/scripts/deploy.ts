/**
 * Deploy a fresh AssetRegistry to the chain behind RPC_URL and record its
 * address in packages/contracts/deployments/<chainId>.json.
 *
 * Every run creates a new, empty registry: this is how the system is reset to
 * a clean state.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, formatEther, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import artifact from "../artifacts/contracts/AssetRegistry.sol/AssetRegistry.json" with { type: "json" };
import { detectChain, requireEnv, requirePrivateKey } from "./env.ts";

const rpcUrl = requireEnv("RPC_URL");
const account = privateKeyToAccount(requirePrivateKey("DEPLOYER_PRIVATE_KEY"));
const chain = await detectChain(rpcUrl);

const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
const walletClient = createWalletClient({ account, chain, transport: http(rpcUrl) });

const balance = await publicClient.getBalance({ address: account.address });
console.log(`Chain:    ${chain.name} (${chain.id})`);
console.log(`Deployer: ${account.address}`);
console.log(`Balance:  ${formatEther(balance)} ETH`);
if (balance === 0n) {
  throw new Error("The deployer account has no ETH to pay for the deployment.");
}

const hash = await walletClient.deployContract({
  abi: artifact.abi,
  bytecode: artifact.bytecode as `0x${string}`,
});
console.log(`Transaction: ${hash}`);

const receipt = await publicClient.waitForTransactionReceipt({ hash });
if (receipt.status !== "success" || !receipt.contractAddress) {
  throw new Error(`Deployment failed (transaction ${hash}).`);
}

const deployment = {
  chainId: chain.id,
  chainName: chain.name,
  address: receipt.contractAddress,
  issuer: account.address,
  transactionHash: hash,
  blockNumber: Number(receipt.blockNumber),
  deployedAt: new Date().toISOString(),
};

const file = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "deployments",
  `${chain.id}.json`,
);
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, `${JSON.stringify(deployment, null, 2)}\n`);

console.log(`Contract:    ${deployment.address}`);
console.log(`Recorded in: packages/contracts/deployments/${chain.id}.json`);
const explorer = chain.blockExplorers?.default.url;
if (explorer) console.log(`Explorer:    ${explorer}/address/${deployment.address}`);
