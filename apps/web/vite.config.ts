import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig({
  plugins: [react()],
  envDir: repoRoot,
  // Only endpoint URLs reach the browser. DEPLOYER_PRIVATE_KEY does not.
  envPrefix: ["VITE_", "RPC_URL"],
  // Keys live in the browser's storage for this exact address, so the app must
  // always open at the same one: fail instead of moving to another port.
  server: { port: 5173, strictPort: true, fs: { allow: [repoRoot] } },
});
