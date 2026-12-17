import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

export const input = z.object({ tour: z.enum(["on", "off"]) });

// Save the signed-in person's preferences; only known keys are accepted.
export default defineFunction<typeof input>(async (ctx) => {
  refuseCrossSite(ctx as any);
  const who = String((ctx as any).userId ?? (ctx as any).identity?.user?.id ?? "");
  if (!who) return ctx.error(401, "Not signed in.");
  const key = `prefs:${who}`;
  const prefs = ((await ctx.kv().getItem(key)) as Record<string, unknown> | null) ?? {};
  const next = { ...prefs, tour: ctx.input.tour };
  await ctx.kv().setItem(key, next);
  return { ok: true, prefs: next };
}, { input });
