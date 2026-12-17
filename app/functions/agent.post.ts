import { defineFunction } from "@trayai/helix-sdk";
import { z } from "zod";
// A deployed function must import the agent so it registers; helix dev loads _agents/ itself.
import "./_agents/invoice-desk";
import { APP_USERS } from "./_shared/access";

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
  const { sessionId, prompt, approvals } = ctx.input;
  const result = await ctx.agent("invoice-desk").generate(approvals ? { sessionId, approvals } : { sessionId, prompt });
  return {
    sessionId: result.sessionId,
    status: result.status,
    text: result.text,
    pendingApprovals: result.pendingApprovals ?? [],
    toolCalls: result.steps.flatMap((s) => s.toolCalls.map((c) => ({ tool: c.toolName, input: c.input }))),
  };
}, { input });
