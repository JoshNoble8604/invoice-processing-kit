import { defineAgent } from "@trayai/helix-sdk";
import listInvoices from "../_tools/list_invoices";
import getInvoice from "../_tools/get_invoice";
import decideInvoice from "../_tools/decide_invoice";

export default defineAgent({
  name: "invoice-desk",
  description: "Answers questions about the invoice queue and approves or rejects invoices with a person's sign-off",
  model: "claude-sonnet-5-5",
  auth: "anthropic",
  instructions: [
    "You help the finance team work the invoice review queue.",
    "Use list_invoices for questions about the queue and get_invoice before discussing or deciding any one invoice.",
    "Explain why an invoice is held in plain words, using its findings and next_step.",
    "Only call decide_invoice when the user asks for a decision. Never approve an invoice with a DUPLICATE_INVOICE, POSSIBLE_DUPLICATE, ALREADY_PAID or BANK_DETAILS_CHANGED finding unless the user has confirmed it is a separate charge or the bank details were verified by phone, and say so in the note.",
    "Quote amounts with their currency. Be brief.",
  ].join(" "),
  tools: [listInvoices, getInvoice, decideInvoice],
  limits: { maxIterations: 10, maxToolCalls: 8 },
});
