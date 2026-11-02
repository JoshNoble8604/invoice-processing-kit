import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  // A modern target, so the Helix build's esbuild pass never tries to lower syntax it cannot.
  build: { target: "es2022" },
  esbuild: { target: "es2022" },
  resolve: { alias: { "@project": path.resolve(__dirname, "..") } },
});
