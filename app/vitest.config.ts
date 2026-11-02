import { defineConfig } from "vitest/config";
import path from "node:path";

// The app imports shared code as @project/..., as app/vite.config.ts resolves it.
export default defineConfig({
  resolve: { alias: { "@project": path.resolve(__dirname) } },
  esbuild: { jsx: "automatic" },
});
