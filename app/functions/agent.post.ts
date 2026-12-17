import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
// A deployed function must import the agent so it registers; helix dev loads _agents/ itself.
import "./_agents/invoice-desk";
import { APP_USERS } from "./_shared/access";
import { refuseCrossSite } from "./_shared/request";

/** Only people holding one of the app's Helix roles (functions/_shared/access.ts). */
export const access = APP_USERS;

// Chat with the invoice-desk agent. A new message goes as `prompt`; decisions on held tool
// calls go as `approvals`, on their own, one for every pending call (the SDK's rule).

export const input = z.object({
  sessionId: z.string().optional(),
  prompt: z.string().max(4000).optional(),
  approvals: z.array(z.object({ id: z.string(), approved: z.boolean(), reason: z.string().max(500).optional() })).max(20).optional(),
});

export default defineFunction<typeof input>(async (ctx) => {
  refuseCrossSite(ctx as any);
  const { sessionId, prompt, approvals } = ctx.input;
  // A session (its messages and its held decisions) belongs to the person who started it.
  const me = String(ctx.identity?.user?.id ?? "");
  if (!me) return ctx.error(401, "Not signed in.");
  const kv = ctx.kv();
  const owner = (id: string) => `agent-session:${encodeURIComponent(id)}`;
  if (sessionId && (await kv.getItem(owner(sessionId))) !== me) return ctx.error(403, "That conversation is someone else's. Start a new one.");
  if (!sessionId && approvals) return ctx.error(400, "Approvals need the conversation they belong to.");
  const result = await ctx.agent("invoice-desk").generate(approvals ? { sessionId, approvals } : { sessionId, prompt });
  if (!sessionId) await kv.setItem(owner(result.sessionId), me);
  return {
    sessionId: result.sessionId,
    status: result.status,
    text: result.text,
    pendingApprovals: result.pendingApprovals ?? [],
    toolCalls: result.steps.flatMap((s) => s.toolCalls.map((c) => ({ tool: c.toolName, input: c.input }))),
  };
}, { input });
