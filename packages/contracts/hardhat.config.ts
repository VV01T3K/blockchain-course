import { fileURLToPath } from "node:url";
import hardhatViem from "@nomicfoundation/hardhat-viem";
import type { HardhatUserConfig } from "hardhat/config";

const config: HardhatUserConfig = {
  plugins: [hardhatViem],
  solidity: {
    // Must match the exact `solc` version pinned in package.json.
    version: "0.8.38",
    // Use the compiler from node_modules. Hardhat's own compiler download
    // does not work when Hardhat runs on bun.
    path: fileURLToPath(import.meta.resolve("solc/soljson.js")),
    settings: {
      // Pinned so the bytecode runs on both the simulated chain and Sepolia.
      evmVersion: "cancun",
      optimizer: { enabled: true, runs: 200 },
    },
  },
};

export default config;
