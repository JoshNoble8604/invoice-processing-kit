import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";

// Who is signed in, as the platform says — decisions are recorded against this id.
export const output = z.object({ user_id: z.string().default("") });

export default defineFunction(async (ctx) => ({
  user_id: String((ctx as any).userId ?? (ctx as any).identity?.user?.id ?? ""),
}));
