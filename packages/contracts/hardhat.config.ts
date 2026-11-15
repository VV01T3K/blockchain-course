import { fileURLToPath } from "node:url";
import hardhatViem from "@nomicfoundation/hardhat-viem";
import type { HardhatUserConfig } from "hardhat/config";
import { version as solcVersion } from "solc/package.json" with { type: "json" };

const config: HardhatUserConfig = {
  plugins: [hardhatViem],
  solidity: {
    version: solcVersion,
    // Hardhat's own compiler download doesn't work under bun.
    path: fileURLToPath(import.meta.resolve("solc/soljson.js")),
    settings: {
      // Pinned so the bytecode runs on both the simulated chain and Sepolia.
      evmVersion: "cancun",
      optimizer: { enabled: true, runs: 200 },
    },
  },
};

export default config;
