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
import { createPublicClient, createWalletClient, formatEther, formatGwei, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { type Deployment, assetRegistryAbi, assetRegistryBytecode } from "../src/index.ts";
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

// Refuse up front if the account cannot pay the worst-case fee, instead of
// letting the endpoint reject the transaction with a less clear message.
const [gas, fees] = await Promise.all([
  publicClient.estimateGas({ account: account.address, data: assetRegistryBytecode }),
  publicClient.estimateFeesPerGas(),
]);
const cost = gas * fees.maxFeePerGas;
console.log(`Cost:     up to ${formatEther(cost)} ETH (${gas} gas at ${formatGwei(fees.maxFeePerGas)} gwei)`);
if (balance < cost) {
  throw new Error(
    `The deployer account has ${formatEther(balance)} ETH but the deployment may cost up to ` +
      `${formatEther(cost)} ETH. Send at least ${formatEther(cost - balance)} ETH more to ${account.address}.`,
  );
}

const hash = await walletClient.deployContract({
  abi: assetRegistryAbi,
  bytecode: assetRegistryBytecode,
  gas,
  maxFeePerGas: fees.maxFeePerGas,
  maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
});
console.log(`Transaction: ${hash}`);

const receipt = await publicClient.waitForTransactionReceipt({ hash });
if (receipt.status !== "success" || !receipt.contractAddress) {
  throw new Error(`Deployment failed (transaction ${hash}).`);
}

const deployment: Deployment = {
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
