import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";

// Who can open this app: the people given access to the Helix project in Access Control, so the
// Approval policy page can offer them by name instead of asking for a user id. Read through the
// Tray API credential (trayapi). When every workspace member has access, those are not listed
// here (the access API lists only people added by name); they still appear once they sign in.

export const output = z.object({
  ok: z.boolean(), message: z.string().default(""),
  all_workspace_members: z.boolean().default(false),
  members: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
});

export default defineFunction(async (ctx) => {
  const projectId = String((ctx.config as any).helixProjectId ?? "");
  if (!projectId) return { ok: false, message: "helixProjectId is not configured.", all_workspace_members: false, members: [] };
  try {
    const r = await ctx.http.authed("trayapi").get(`https://api.tray.io/private/v1/helix/projects/${projectId}/access`);
    if (r.status !== 200) return { ok: false, message: `Access list answered ${r.status}.`, all_workspace_members: false, members: [] };
    const body: any = typeof r.body === "string" ? JSON.parse(r.body) : r.body;
    const members = (Array.isArray(body?.entries) ? body.entries : [])
      .map((e: any) => ({ id: String(e?.user?.id ?? ""), name: String(e?.user?.name ?? "") }))
      .filter((m: { id: string }) => m.id);
    return { ok: true, message: "", all_workspace_members: !!body?.mode?.allWorkspaceMembers, members };
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e), all_workspace_members: false, members: [] };
  }
});
