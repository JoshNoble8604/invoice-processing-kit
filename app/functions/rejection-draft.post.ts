import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
import { callFinApi } from "../lib/finapi";
import { sessionRoles } from "../lib/signing";
import { draftKey, type Draft } from "../lib/rejections";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// The follow-up a rejection calls for, drafted by the Tray agent (FIN-API rejection_draft →
// FIN-REJECT): the request for a PO, a corrected invoice, a reissue, or an internal call-back task
// for changed bank details. mode "read" returns the draft kept for this rejection (or none);
// "draft" asks the agent (again) and keeps what comes back, a failure included, so the person who
// handles it sees why and can press Draft again. Nothing is sent from here or from Tray.
// Only managers and admins (Helix roles) read or draft; FIN-API refuses anyone else again, and
// FIN-REJECT a rejection that is not open.

export const input = z.object({
  drive_item_id: z.string().min(1).max(200),
  rejection_id: z.string().regex(/^rej-[a-z0-9]{1,20}$/),
  mode: z.enum(["read", "draft"]).default("read"),
});

export default defineFunction<typeof input>(async (ctx) => {
  refuseCrossSite(ctx as any);
  const who = String((ctx as any).userId ?? (ctx as any).identity?.user?.id ?? "");
  const kv = ctx.kv();
  const key = draftKey(ctx.input.drive_item_id, ctx.input.rejection_id);
  // Drafts are for managers and admins (FIN-API's rule for drafting; with Helix roles its manager
  // and admin are exactly these). Reading a kept one is held to the same rule here.
  const roles = sessionRoles(ctx);
  if (!roles.includes("manager") && !roles.includes("admin")) return { ok: true, draft: null };
  if (ctx.input.mode === "read") {
    const kept = (await kv.getItem(key).catch(() => null)) as Draft | null;
    return { ok: true, draft: kept ?? null };
  }
  let draft: Draft;
  try {
    const r = await callFinApi<any>(ctx as any, { action: "rejection_draft", user: who, drive_item_id: ctx.input.drive_item_id }, 120_000);
    const rec = r?.record && typeof r.record === "object" ? r.record : {};
    draft = r?.ok && rec.body
      ? { ok: true, at: new Date().toISOString(), subject: String(rec.subject ?? "").slice(0, 200), body: String(rec.body).slice(0, 3000), to_hint: String(rec.to_hint ?? "").slice(0, 200) }
      : { ok: false, at: new Date().toISOString(), message: String(r?.message || rec.message || "The agent returned no draft.").slice(0, 300) };
  } catch (e: any) {
    draft = { ok: false, at: new Date().toISOString(), message: String(e?.message ?? e).slice(0, 300) };
  }
  // Keep a good draft: a refused or failed attempt (an AP user's, say) never replaces one.
  const kept = draft.ok ? null : ((await kv.getItem(key).catch(() => null)) as Draft | null);
  if (draft.ok || !kept?.ok) await kv.setItem(key, draft);
  if (!draft.ok) ctx.log.warn("Rejection draft failed", { drive_item_id: ctx.input.drive_item_id, message: draft.message });
  return { ok: draft.ok, draft };
}, { input });
