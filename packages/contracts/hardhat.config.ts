import { fileURLToPath } from "node:url";
import hardhatViem from "@nomicfoundation/hardhat-viem";
import type { HardhatUserConfig } from "hardhat/config";
// The compiler is the `solc` package pinned in package.json; its version is
// the one Hardhat must be told about.
import { version as solcVersion } from "solc/package.json" with { type: "json" };

const config: HardhatUserConfig = {
  plugins: [hardhatViem],
  solidity: {
    version: solcVersion,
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
