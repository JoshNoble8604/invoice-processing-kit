import { describe, it, expect } from "vitest";
import * as rules from "../lib/validation.js";
import { signedStepInput, PLACES } from "./_signed";

// Payment controls: roles, limits, two approvers, no approving your own corrections, bank call-back.
const placed = (i: any) => (i && typeof i === "object" ? { ...PLACES, ...i } : i);
const v: any = rules;

const policy = v.readApprovalPolicy(JSON.stringify({
  admins: ["ada"], approvers: ["bo", "cy"], reviewers: ["rex"], two_approvers_above: 10,
}));
const limits = { GBP: 7500, USD: 10000 };
const summary = (total: number, extra: Record<string, unknown> = {}) => ({ currency: "GBP", total, bank_ref: "acct:1|sort:2", ...extra });
const gate = (o: Record<string, unknown>) => v.decisionGate({ policy, limits, findings: [], history: [], corrected: [], note: "", ...o });

describe("the approval policy", () => {
  it("reads roles from the project setting, the higher role winning", () => {
    const p = v.readApprovalPolicy({ admins: ["a"], approvers: ["a", "b"], reviewers: "*" });
    expect(p.configured).toBe(true);
    expect(v.roleOf(p, "a")).toBe("admin");
    expect(v.roleOf(p, "b")).toBe("approver");
    expect(v.roleOf(p, "anyone")).toBe("reviewer");
    expect(v.roleOf(p, "unidentified session")).toBeNull();
    expect(p.twoAbove).toBe(10);
  });

  it("fails closed when the setting is missing, unreadable or names no admin", () => {
    for (const raw of [undefined, "", "{not json", JSON.stringify({ approvers: ["b"] })]) {
      const r = v.decisionGate({ policy: v.readApprovalPolicy(raw), user: "b", action: "approve", summary: summary(10), limits });
      expect(r).toMatchObject({ ok: false, code: "NO_POLICY" });
    }
  });

  it("refuses someone with no role", () => {
    expect(gate({ action: "save", user: "stranger" })).toMatchObject({ ok: false, code: "NO_ROLE" });
  });
});

describe("roles and limits", () => {
  it("lets an AP user save corrections and approve only what nothing holds, never reject", () => {
    expect(gate({ action: "save", user: "rex" })).toMatchObject({ ok: true, state: null });
    expect(gate({ action: "approve", user: "rex", summary: summary(10) })).toMatchObject({ ok: true, state: "approved", role: "reviewer" });
    expect(gate({ action: "approve", user: "rex", summary: summary(10), findings: ["TAX_RATE_MISMATCH"], note: "checked with the vendor" }))
      .toMatchObject({ ok: false, code: "ROLE_TOO_LOW" });
    expect(gate({ action: "approve", user: "rex", summary: summary(7500.01) })).toMatchObject({ ok: false, code: "ROLE_TOO_LOW" });
    expect(gate({ action: "reject", user: "rex" })).toMatchObject({ ok: false, code: "ROLE_TOO_LOW" });
  });

  it("gives a rules editor no say over invoices, and the fields and rules to change", () => {
    const p = v.readApprovalPolicy({ admins: ["ada"], approvers: ["bo"], reviewers: ["rex"], rules_editors: ["rae", "bo"] });
    expect(v.roleOf(p, "rae")).toBeNull();
    expect(v.decisionGate({ action: "save", user: "rae", policy: p, limits: { GBP: 7500 }, summary: summary(10) })).toMatchObject({ ok: false, code: "NO_ROLE" });
    expect(v.roleOf(p, "bo")).toBe("approver");
    const state = { ok: true, policy: v.cleanPolicy({ admins: ["ada"], approvers: ["bo"], reviewers: ["rex"], rules_editors: ["rae", "ada"] }).policy, settings_admins: [] };
    expect(state.policy.rules_editors).toEqual(["rae"]);
    expect(v.policyView(state, "rae", {}).you).toMatchObject({ role: "", rules_editor: true, can_edit: false });
    expect(v.policyView(state, "rex", {}).you).toMatchObject({ role: "reviewer", rules_editor: false });
    expect(v.policyChanges(null, state.policy)).toContain("added rae as rules editor");
  });

  it("lets an approver approve up to the limit and not above it", () => {
    expect(gate({ action: "approve", user: "bo", summary: summary(7500) })).toMatchObject({ ok: true, state: "approved" });
    expect(gate({ action: "approve", user: "bo", summary: summary(7500.01), findings: ["OVER_APPROVAL_LIMIT"] }))
      .toMatchObject({ ok: false, code: "ADMIN_NEEDED" });
    expect(gate({ action: "approve", user: "ada", summary: summary(9000), findings: ["OVER_APPROVAL_LIMIT"] }))
      .toMatchObject({ ok: true, state: "approved" });
  });

  it("needs two different people, one an admin, above ten times the limit", () => {
    const big = summary(80000);
    const first = gate({ action: "approve", user: "bo", summary: big, findings: ["OVER_APPROVAL_LIMIT"] });
    expect(first).toMatchObject({ ok: true, state: "awaiting_approval", approvals: 1, needed: 2 });
    const history = [{ decision: "approve", by: "bo", role: "approver" }];
    expect(gate({ action: "approve", user: "bo", summary: big, history })).toMatchObject({ ok: false, code: "ALREADY_APPROVED" });
    expect(gate({ action: "approve", user: "cy", summary: big, history })).toMatchObject({ ok: false, code: "ADMIN_NEEDED" });
    expect(gate({ action: "approve", user: "ada", summary: big, history })).toMatchObject({ ok: true, state: "approved", approvals: 2 });
  });

  it("treats a currency with no limit, or no total, as needing two approvals with an admin", () => {
    expect(v.approvalsNeeded({ currency: "CHF", total: 5 }, limits, policy)).toMatchObject({ count: 2, admin: true });
    expect(v.approvalsNeeded({ currency: "GBP", total: null }, limits, policy)).toMatchObject({ count: 2, admin: true });
  });

  it("uses the size of a credit note, not its sign", () => {
    expect(v.approvalsNeeded({ currency: "GBP", total: -9000 }, limits, policy)).toMatchObject({ count: 1, admin: true });
  });
});

describe("segregation of duties", () => {
  it("refuses an approval that changes who is paid or how much in the same request", () => {
    expect(gate({ action: "approve", user: "bo", summary: summary(10), corrected: ["Inv_Total"] }))
      .toMatchObject({ ok: false, code: "OWN_CORRECTION" });
    expect(gate({ action: "approve", user: "bo", summary: summary(10), lines_corrected: true }))
      .toMatchObject({ ok: false, code: "OWN_CORRECTION" });
    // A due date or an address is not a payment field.
    expect(gate({ action: "approve", user: "bo", summary: summary(10), corrected: ["Inv_Due_Date"] })).toMatchObject({ ok: true });
  });

  it("refuses the person who corrected a payment field earlier", () => {
    const history = [{ decision: "save", by: "bo", corrected: ["Inv_Bank_IBAN"] }];
    expect(gate({ action: "approve", user: "bo", summary: summary(10), history })).toMatchObject({ ok: false, code: "OWN_CORRECTION" });
  });

  it("cancels an approval when a payment field changes after it", () => {
    const history = [{ decision: "approve", by: "ada", role: "admin" }, { decision: "save", by: "rex", corrected: ["Inv_Total"] }];
    expect(v.standingApprovals(history)).toEqual([]);
    const r = gate({ action: "approve", user: "bo", summary: summary(80000), history });
    expect(r).toMatchObject({ ok: true, state: "awaiting_approval", approvals: 1 });
  });
});

describe("bank details", () => {
  const callBack = { method: "call-back", phone: "+44 20 7946 0000", contact: "Accounts, J Smith", confirmed: true };

  it("refuses approval of new bank details until someone else records a call-back", () => {
    const f = ["NEW_BANK_DETAILS"], note = "first invoice from this vendor";
    expect(gate({ action: "approve", user: "bo", summary: summary(10), findings: f, note })).toMatchObject({ ok: false, code: "BANK_NOT_VERIFIED" });
    const mine = [{ decision: "verify_bank", by: "bo", bank_ref: "acct:1|sort:2" }];
    expect(gate({ action: "approve", user: "bo", summary: summary(10), findings: f, note, history: mine })).toMatchObject({ ok: false, code: "BANK_NOT_VERIFIED" });
    const rexs = [{ decision: "verify_bank", by: "rex", bank_ref: "acct:1|sort:2" }];
    expect(gate({ action: "approve", user: "bo", summary: summary(10), findings: f, note, history: rexs })).toMatchObject({ ok: true, state: "approved" });
  });

  it("does not let a call-back on other details cover the ones now on the invoice", () => {
    const old = [{ decision: "verify_bank", by: "rex", bank_ref: "acct:9|sort:9" }];
    expect(gate({ action: "approve", user: "bo", summary: summary(10), findings: ["BANK_DETAILS_CHANGED"], note: "vendor moved banks", history: old }))
      .toMatchObject({ ok: false, code: "BANK_NOT_VERIFIED" });
  });

  it("records a call-back only with the number called, who confirmed, and their confirmation", () => {
    const f = ["NEW_BANK_DETAILS"];
    expect(gate({ action: "verify_bank", user: "rex", summary: summary(10), findings: f, verification: callBack })).toMatchObject({ ok: true, bank_ref: "acct:1|sort:2" });
    expect(gate({ action: "verify_bank", user: "rex", summary: summary(10), findings: f, verification: { ...callBack, phone: "" } })).toMatchObject({ code: "BAD_VERIFICATION" });
    expect(gate({ action: "verify_bank", user: "rex", summary: summary(10), findings: f, verification: { ...callBack, contact: " " } })).toMatchObject({ code: "BAD_VERIFICATION" });
    expect(gate({ action: "verify_bank", user: "rex", summary: summary(10), findings: f, verification: { ...callBack, confirmed: false } })).toMatchObject({ code: "BAD_VERIFICATION" });
    expect(gate({ action: "verify_bank", user: "rex", summary: summary(10), findings: [], verification: callBack })).toMatchObject({ code: "NO_BANK_HOLD" });
  });

  it("treats a bank field a person typed as changed details, whatever the read found", () => {
    const fields = { Inv_Bank_IBAN: { v: "GB00X", by: "human", was: "GB00Y" } };
    expect(v.gateFindings({ errors: [] }, fields)).toEqual(["BANK_DETAILS_CHANGED"]);
  });
});

describe("reasons and findings", () => {
  it("needs a reason to approve past a finding, but not past the amount alone", () => {
    expect(gate({ action: "approve", user: "bo", summary: summary(10), findings: ["DUPLICATE_INVOICE"] })).toMatchObject({ ok: false, code: "REASON_NEEDED" });
    expect(gate({ action: "approve", user: "bo", summary: summary(10), findings: ["DUPLICATE_INVOICE"], note: "separate charge, confirmed" })).toMatchObject({ ok: true });
    expect(gate({ action: "approve", user: "ada", summary: summary(9000), findings: ["OVER_APPROVAL_LIMIT"] })).toMatchObject({ ok: true });
  });

  it("weighs the re-check after corrections, keeping the read's on-file holds", () => {
    const validation = {
      errors: [{ code: "DOES_NOT_ADD_UP" }, { code: "DUPLICATE_INVOICE" }],
      after_review: { errors: [] },
    };
    expect(v.gateFindings(validation, {})).toEqual(["DUPLICATE_INVOICE"]);
    expect(v.gateFindings({ errors: [{ code: "DOES_NOT_ADD_UP" }] }, {})).toEqual(["DOES_NOT_ADD_UP"]);
  });

  it("keeps what the re-check cannot work out again (fail closed), so a small correction clears no hold", () => {
    const validation = {
      errors: [{ code: "BILLED_TO_OTHER_COMPANY" }, { code: "NEW_VENDOR" }, { code: "PO_NOT_FOUND" }, { code: "NOT_ON_PAGE" }, { code: "DUE_DATE_TERMS_MISMATCH" }],
      after_review: { errors: [] },
    };
    expect(v.gateFindings(validation, {})).toEqual(["BILLED_TO_OTHER_COMPANY", "NEW_VENDOR", "PO_NOT_FOUND", "NOT_ON_PAGE"]);
    // A re-read has already carried forward what it could not settle.
    expect(v.gateFindings({ ...validation, after_review: { errors: [{ code: "NEW_VENDOR" }], reread: true } }, {})).toEqual(["NEW_VENDOR"]);
  });
});

describe("FIN-API's decision steps with the controls", async () => {
  const { readFileSync } = await import("node:fs");
  const vm = await import("node:vm");
  const block = readFileSync("build/tray/FIN-API.decide-plan.js", "utf8");
  const readBlock = readFileSync("build/tray/FIN-API.read-action.js", "utf8");
  const run = (file: string, input: Record<string, unknown>, withBlock = false) => {
    const sandbox: Record<string, any> = { exports: {} };
    vm.createContext(sandbox);
    const pre = file === "FIN-API.read-action-step.js" ? readBlock + "\n\n" : withBlock ? block + "\n" : "";
    new vm.Script(pre + readFileSync(`tray/${file}`, "utf8")).runInContext(sandbox);
    return sandbox.exports.step(placed(file === "FIN-API.read-action-step.js" ? signedStepInput(input) : input));
  };
  const pol = JSON.stringify({ admins: ["ada"], approvers: ["bo"], reviewers: "*" });
  const row = (total: number, errors: unknown[] = [], decisions: unknown[] = [], state = "pending") => [{ id: "7", properties: {
    "9WE8YL-EPJAO3": "d", "WWO2NY-WRVEGO": "a.pdf", "NGVEEZ-QZYAXK": state,
    "MYO6LG-5WW64X": JSON.stringify({ currency: "GBP", total, bank_ref: "acct:1|sort:2" }),
    "KA4QOA-PX5KWB": JSON.stringify({ Inv_Total: { v: total, c: 1 }, Inv_Currency: { v: "GBP", c: 1 } }),
    "OZLW2E-6OGXGW": JSON.stringify({ errors, decisions }) } }];
  const plan = (decide: Record<string, unknown>, ext: unknown) =>
    run("FIN-API.decide-plan-step.js", { policy: pol, limit: "10000", decide: { drive_item_id: "d", ...decide }, ext1: ext }, true);

  it("follows the Rules page: a warn-only finding no longer holds, and its limits apply", () => {
    const held = row(100, [{ code: "TAX_RATE_MISMATCH" }]);
    expect(plan({ decision: "approve", decided_by: "rex", rules: { warn_only: ["TAX_RATE_MISMATCH"] } }, held)).toMatchObject({ found: true, review_state: "approved" });
    expect(plan({ decision: "approve", decided_by: "rex", rules: { limits: { GBP: 50 } } }, row(100))).toMatchObject({ refused: true, code: "ROLE_TOO_LOW" });
  });

  it("refuses an AP user's approval of a held invoice, writes nothing, and records the attempt", () => {
    expect(plan({ decision: "approve", decided_by: "rex" }, row(100))).toMatchObject({ found: true, review_state: "approved" });
    const out = plan({ decision: "approve", decided_by: "rex", note: "looked at it closely" }, row(100, [{ code: "TAX_RATE_MISMATCH" }]));
    expect(out).toMatchObject({ found: false, refused: true, code: "ROLE_TOO_LOW" });
    expect(out.fields_json).toBeUndefined();
    expect(out.event).toMatchObject({ action: "approve", by: "rex", role: "reviewer", outcome: "refused", file_name: "a.pdf" });
  });

  it("saves a reviewer's correction without deciding or moving the file", () => {
    const out = plan({ decision: "save", decided_by: "rex", corrections: { Inv_Total: "120" } }, row(100));
    expect(out).toMatchObject({ found: true, review_state: "pending", move: false });
    expect(JSON.parse(out.validation_json).decisions[0]).toMatchObject({ decision: "save", by: "rex", role: "reviewer", corrected: ["Inv_Total"] });
    expect(out.event).toMatchObject({ outcome: "recorded", action: "save" });
  });

  it("holds a large invoice for a second approver, then settles it", () => {
    const first = plan({ decision: "approve", decided_by: "bo" }, row(80000, [{ code: "OVER_APPROVAL_LIMIT" }]));
    expect(first).toMatchObject({ found: true, review_state: "awaiting_approval", move: false });
    const decisions = JSON.parse(first.validation_json).decisions;
    expect(decisions[0]).toMatchObject({ decision: "approve", by: "bo", approval: "1 of 2" });
    const second = plan({ decision: "approve", decided_by: "ada" }, row(80000, [{ code: "OVER_APPROVAL_LIMIT" }], decisions, "awaiting_approval"));
    expect(second).toMatchObject({ found: true, review_state: "approved", move: true, target_name: "Processed" });
  });

  it("asks FIN-NSB again for a bill, and says what happened in NetSuite after an approval", () => {
    expect(run("FIN-API.read-action-step.js", { t: { body: { action: "post_bill", drive_item_id: " d " } } })).toMatchObject({ action: "post_bill", bill_input: { drive_item_id: "d" } });
    expect(run("FIN-API.read-action-step.js", { t: { body: { action: "post_bill" } } }).action).toBe("invalid");
    const p = { file_name: "a.pdf", review_state: "approved", move: true, target_name: "Processed", ledger_found: true };
    const made = run("FIN-API.decide-reply-step.js", { plan: p, move: { ok: true }, bill: { bill: { id: "9", number: "VENDBILL9" }, message: "NetSuite bill VENDBILL9 (Open)" } });
    expect(made.message).toBe("a.pdf approved; file is in Processed; NetSuite bill VENDBILL9 (Open)");
    expect(run("FIN-API.decide-reply-step.js", { plan: p, move: { ok: true }, bill: {} }).message).toContain("NetSuite bill is being made");
    expect(run("FIN-API.decide-reply-step.js", { plan: p, move: { ok: false, message: "x" } }).message).not.toContain("NetSuite bill");
    expect(run("FIN-API.decide-reply-step.js", { plan: { ...p, review_state: "rejected", target_name: "Exceptions" }, move: { ok: true } }).message).not.toContain("NetSuite");
  });

  it("records a bank call-back and then lets another approver approve", () => {
    const held = [{ code: "NEW_BANK_DETAILS" }];
    const call = { method: "call-back", phone: "020 7946 0000", contact: "J Smith", confirmed: true };
    expect(run("FIN-API.read-action-step.js", { t: { body: { action: "decide", drive_item_id: "d", decision: "verify_bank", verification: call } } }).decide_input.verification)
      .toEqual(call);
    expect(run("FIN-API.read-action-step.js", { t: { body: { action: "decide", drive_item_id: "d", decision: "verify_bank" } } }).action).toBe("invalid");
    const v1 = plan({ decision: "verify_bank", decided_by: "rex", verification: call }, row(100, held));
    expect(v1).toMatchObject({ found: true, review_state: "pending", move: false });
    const decisions = JSON.parse(v1.validation_json).decisions;
    expect(decisions[0]).toMatchObject({ decision: "verify_bank", by: "rex", bank_ref: "acct:1|sort:2", phone: "020 7946 0000", contact: "J Smith" });
    const ok = plan({ decision: "approve", decided_by: "bo", note: "first invoice, called back" }, row(100, held, decisions));
    expect(ok).toMatchObject({ found: true, review_state: "approved", move: true });
  });

  it("takes the policy and limit from script-1, as deployed", () => {
    const read = run("FIN-API.read-action-step.js", { t: { body: { action: "decide", drive_item_id: "d", decision: "approve", decided_by: "bo" } }, policy: pol, limit: "10000" });
    // Until a version is saved, the project setting is the policy (cleaned, as every version is).
    expect(JSON.parse(read.decide_input.policy)).toMatchObject({ admins: ["ada"], approvers: ["bo"], reviewers: "*" });
    expect(read.decide_input.limit).toBe("10000");
    const out = run("FIN-API.decide-plan-step.js", { decide: read.decide_input, ext1: row(100) }, true);
    expect(out).toMatchObject({ found: true, review_state: "approved", move: true });
    const none = run("FIN-API.read-action-step.js", { t: { body: { action: "decide", drive_item_id: "d", decision: "approve", decided_by: "bo" } } });
    expect(run("FIN-API.decide-plan-step.js", { decide: none.decide_input, ext1: row(100) }, true)).toMatchObject({ refused: true, code: "NO_POLICY" });
  });

  it("rejects with the file going to Exceptions", () => {
    const out = plan({ decision: "reject", decided_by: "bo", reason: "math", note: "Total is 10 more than the lines" }, row(100));
    expect(out).toMatchObject({ review_state: "rejected", move: true, target_name: "Exceptions" });
    expect(JSON.parse(out.validation_json).rejection).toMatchObject({ code: "math", status: "open", owner: "", owner_role: "approver", by: "bo" });
  });

  it("refuses a rejection without a reason or with too short a note", () => {
    expect(plan({ decision: "reject", decided_by: "bo" }, row(100))).toMatchObject({ refused: true, code: "REASON_REQUIRED" });
    expect(plan({ decision: "reject", decided_by: "bo", reason: "math", note: "bad" }, row(100))).toMatchObject({ refused: true, code: "REASON_REQUIRED" });
  });
});

describe("what the review screen says agrees with FIN-API's rules", async () => {
  const c = await import("../lib/controls");
  it("uses the same payment fields, standing approvals and findings", () => {
    expect([...c.PAYMENT_FIELDS].sort()).toEqual([...v.PAYMENT_FIELDS].sort());
    const history = [{ decision: "approve", by: "a" }, { decision: "save", by: "r", corrected: ["Inv_Total"] }, { decision: "approve", by: "b" }];
    expect(c.standingApprovals(history).map((d: any) => d.by)).toEqual(v.standingApprovals(history).map((d: any) => d.by));
    const inv: any = { validation: { errors: [{ code: "DOES_NOT_ADD_UP" }, { code: "NEW_BANK_DETAILS" }, { code: "NEW_VENDOR" }], after_review: { errors: [] } },
      fields: { Inv_Bank_IBAN: { v: "x", by: "human" } }, summary: { bank_ref: "iban:x" } };
    expect(c.currentFindings(inv)).toEqual(v.gateFindings(inv.validation, inv.fields));
  });

  it("finds the call-back for the bank details now on the invoice", () => {
    const inv: any = { summary: { bank_ref: "acct:1" }, fields: {}, validation: { errors: [{ code: "NEW_BANK_DETAILS" }],
      decisions: [{ decision: "verify_bank", by: "r", bank_ref: "acct:9" }, { decision: "verify_bank", by: "s", bank_ref: "acct:1", phone: "020" }] } };
    const view = c.controlsView(inv);
    expect(view).toMatchObject({ bankHold: true, needsReason: ["NEW_BANK_DETAILS"] });
    expect(view.callBack?.by).toBe("s");
    expect(c.describeDecision(view.callBack!)).toBe("recorded a bank call-back to 020");
  });
});
