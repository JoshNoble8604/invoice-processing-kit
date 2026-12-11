import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";

// Who is signed in, as the platform says (decisions are recorded against this id), and the Helix
// roles they hold on this app. Open to anyone who can open the app (no `access` rule), so the app
// can tell someone without a role how to get one instead of failing on every other route.
export const output = z.object({
  user_id: z.string().default(""),
  name: z.string().default(""),
  roles: z.array(z.string()).default([]),
});

export default defineFunction(async (ctx) => {
  const user = (ctx as any).identity?.user;
  return {
    user_id: String((ctx as any).userId ?? user?.id ?? ""),
    name: String(user?.name ?? ""),
    roles: Array.isArray(user?.roles) ? user.roles.map((r: unknown) => String(r)) : [],
  };
});
