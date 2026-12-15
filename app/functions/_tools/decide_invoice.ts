import { z } from "zod";
import { defineTool } from "@trayai/helix-sdk";
import { callFinApi } from "../../lib/finapi";
import { findInvoice, loadInvoices } from "../../lib/desk";
import { controlsView } from "../../lib/controls";

// The one write. Approving files the PDF to Processed and rejecting files it to Exceptions,
// through FIN-API "decide", exactly as the review screen does. Always held for a person.
export default defineTool({
  name: "decide_invoice",
  description:
    "Approve or reject a pending invoice by drive_item_id, with a note giving the reason. " +
    "Every call is held for a person to approve before it runs; if it returns ok, they approved it. " +
    "Do not ask the user for that approval yourself. Call get_invoice first. " +
    "FIN-API enforces the approval policy (roles, limits, two approvers, no approving one's own corrections, bank call-back); " +
    "if it refuses, tell the user its message as given.",
  input: z.object({
    drive_item_id: z.string().min(1),
    decision: z.enum(["approve", "reject"]),
    note: z.string().min(1).max(2000),
  }),
  needsApproval: true,
  handler: async (ctx) => {
    const { drive_item_id, decision, note } = ctx.input;
    const [inv] = findInvoice(await loadInvoices(ctx as any), drive_item_id);
    if (!inv || inv.drive_item_id !== drive_item_id) return { ok: false, message: "No invoice with that drive_item_id." };
    if (inv.review_state !== "pending" && inv.review_state !== "awaiting_approval") return { ok: false, message: `Invoice is ${inv.review_state}, not open.` };
    // New or changed bank details are never approved from the chat: the call-back is recorded on the
    // review screen by someone other than the approver, and a person approves it there.
    if (decision === "approve" && controlsView(inv as any).bankHold)
      return { ok: false, review_state: inv.review_state, moved_to: null, message: "This invoice has new or changed bank details. Record the call-back on the invoice in the review screen (someone other than the approver), then approve it there." };
    // Attributed to the signed-in Tray user who approved the agent's call.
    const who = (ctx as any).userId ?? (ctx as any).identity?.user?.id ?? "unidentified session";
    const r = await callFinApi<any>(ctx as any, {
      action: "decide",
      drive_item_id,
      decision,
      note: `[invoice-desk agent] ${note}`,
      // FIN-API refuses the decision if the invoice changed since it was read just now.
      expect: { review_state: inv.review_state, decisions: inv.validation?.decisions?.length ?? 0 },
      decided_by: who,
    });
    return { ok: r?.ok !== false, review_state: r?.review_state ?? "", moved_to: r?.moved_to ?? null, message: r?.message ?? "" };
  },
});
