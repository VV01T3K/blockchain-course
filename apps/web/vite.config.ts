import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig({
  plugins: [react()],
  envDir: repoRoot,
  // Only endpoint URLs reach the browser. DEPLOYER_PRIVATE_KEY does not.
  envPrefix: ["VITE_", "RPC_URL"],
  server: { fs: { allow: [repoRoot] } },
});
