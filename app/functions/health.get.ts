import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";

export const output = z.object({
  status: z.string(),
  timestamp: z.string(),
});

export default defineFunction(async () => {
  return { status: "ok", timestamp: new Date().toISOString() };
});
