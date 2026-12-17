import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { AREAS, MAX_TEXT, makeFeedback, saveFeedback } from "../lib/feedback";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// A reviewer's suggestion for the app, typed into the form. Kept in the project's file storage.
export const input = z.object({
  text: z.string().min(1).max(MAX_TEXT),
  area: z.enum(AREAS as [string, ...string[]]).default("other"),
  drive_item_id: z.string().max(200).nullable().optional(),
});
export const output = z.object({ ok: z.boolean(), id: z.string().default(""), message: z.string().default("") });

export default defineFunction<typeof input>(async (ctx) => {
  refuseCrossSite(ctx as any);
  // Attributed to the signed-in Tray user. Never a name typed in the browser.
  const who = String((ctx as any).userId ?? (ctx as any).identity?.user?.id ?? "");
  try {
    const f = makeFeedback({ ...ctx.input, via: "form" }, who);
    await saveFeedback(ctx.files() as any, f);
    ctx.log.info("Feedback saved", { id: f.id, area: f.area });
    return { ok: true, id: f.id, message: "" };
  } catch (e: any) {
    ctx.log.warn("Feedback not saved", { error: String(e?.message ?? e) });
    return { ok: false, id: "", message: String(e?.message ?? e) };
  }
}, { input });
