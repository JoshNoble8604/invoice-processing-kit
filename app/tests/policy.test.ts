import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as rules from "../lib/validation.js";
import { signedStepInput, PLACES } from "./_signed";

// The approval policy kept as numbered versions in a data table, with a fingerprint chain and
// the last save remembered in workflow storage. Anything that does not add up stops approvals.
const placed = (i: any) => (i && typeof i === "object" ? { ...PLACES, ...i } : i);
const v: any = rules;
const settings = JSON.stringify({ admins: ["glass"], approvers: [], reviewers: "*" });
const at = (n: number) => `2026-12-03T10:0${n}:00.000Z`;

/** Save in turn, as FIN-API would: returns the rows and the head after each. */
function saves(...steps: Array<{ user: string; policy: unknown; note?: string }>) {
  let rows: any[] = [];
  let head: any = null;
  for (const [i, s] of steps.entries()) {
    const state = v.readPolicyVersions(rows, head, settings);
    const plan = v.planPolicySave({ state, user: s.user, proposed: s.policy, expect_version: state.version, note: s.note, now: at(i) });
    expect(plan, JSON.stringify(plan)).toMatchObject({ ok: true });
    rows = [...rows, plan.row];
    head = plan.head;
  }
  return { rows, head };
}
const p1 = { admins: ["ada"], approvers: ["bo"], reviewers: "*", names: { ada: "Ada", bo: "Bo" } };
const p2 = { ...p1, approvers: ["bo", "cy"] };

describe("sha256Hex", () => {
  it("matches Node's SHA-256, including non-ASCII text and several blocks", () => {
    for (const t of ["", "abc", "héllo ✓ 😀", "x".repeat(1000), "a\nb"]) {
      expect(v.sha256Hex(t)).toBe(createHash("sha256").update(t, "utf8").digest("hex"));
    }
  });
});

describe("cleanPolicy", () => {
  it("keeps each person in their highest role and names only for people listed", () => {
    const c = v.cleanPolicy({ admins: ["a"], approvers: ["a", "b"], reviewers: ["b", "c"], names: { a: "A", z: "Z" } });
    expect(c.policy).toEqual({ admins: ["a"], approvers: ["b"], reviewers: ["c"], two_approvers_above: 10, names: { a: "A" } });
  });
  it("refuses ids that are not ids and thresholds out of range", () => {
    expect(v.cleanPolicy({ admins: ["no spaces"] }).error).toMatch(/Not a user id/);
    expect(v.cleanPolicy({ admins: ["a"], two_approvers_above: 0 }).error).toMatch(/threshold/);
    expect(v.cleanPolicy("{nope").error).toMatch(/JSON/);
  });
});

describe("reading the policy in force", () => {
  it("uses the project setting until the first version is saved", () => {
    const s = v.readPolicyVersions([], null, settings);
    expect(s).toMatchObject({ ok: true, source: "settings", version: 0 });
    expect(s.policy.admins).toEqual(["glass"]);
  });

  it("reads the newest version when the chain and the head agree", () => {
    const { rows, head } = saves({ user: "glass", policy: p1 }, { user: "ada", policy: p2, note: "Cy joins" });
    const s = v.readPolicyVersions(rows, head, settings);
    expect(s).toMatchObject({ ok: true, source: "table", version: 2, saved_by: "ada" });
    expect(s.policy.approvers).toEqual(["bo", "cy"]);
    expect(s.history[0]).toMatchObject({ version: 2, note: "Cy joins", changes: ["added cy as manager"] });
    expect(v.readPolicyVersions([...rows].reverse(), head, settings).version).toBe(2);
  });

  it("stops approvals when a row is edited, deleted or duplicated, or storage disagrees", () => {
    const { rows, head } = saves({ user: "glass", policy: p1 }, { user: "ada", policy: p2 });
    const edited = rows.map((r) => (r.version === 1 ? { ...r, policy_json: JSON.stringify({ ...p1, admins: ["eve"] }) } : r));
    expect(v.readPolicyVersions(edited, head, settings)).toMatchObject({ ok: false, policy: null, problem: expect.stringMatching(/Version 1 was changed/) });
    const top = rows.map((r) => (r.version === 2 ? { ...r, policy_json: JSON.stringify({ ...p2, admins: ["eve"] }) } : r));
    expect(v.readPolicyVersions(top, head, settings).problem).toMatch(/Version 2 was changed/);
    expect(v.readPolicyVersions(rows.slice(0, 1), head, settings).problem).toMatch(/not the last one saved/);
    expect(v.readPolicyVersions([], head, settings).problem).toMatch(/rows were deleted/);
    expect(v.readPolicyVersions(rows, null, settings).ok).toBe(false);
    expect(v.readPolicyVersions([...rows, { ...rows[1], fp: "x" }], head, settings).problem).toMatch(/same moment/);
    expect(v.readPolicyVersions([rows[1]], head, settings).problem).toMatch(/Version 1 is missing/);
  });

  it("lets only a settings admin restart a broken policy, which then reads cleanly", () => {
    const { rows, head } = saves({ user: "glass", policy: p1 });
    const broken = v.readPolicyVersions(rows, null, settings);
    expect(v.planPolicySave({ state: broken, user: "ada", proposed: p1, now: at(5) })).toMatchObject({ ok: false, code: "BROKEN" });
    const plan = v.planPolicySave({ state: broken, user: "glass", proposed: p2, now: at(5) });
    expect(plan).toMatchObject({ ok: true, row: { version: 2, prev_fp: "reset" } });
    const s = v.readPolicyVersions([...rows, plan.row], plan.head, settings);
    expect(s).toMatchObject({ ok: true, version: 2 });
    expect(s.history[0].reset).toBe(true);
    // A restart saved by anyone else is not accepted.
    const forged = { ...plan.row, saved_by: "ada" };
    forged.fp = v.policyFingerprint("reset", forged);
    expect(v.readPolicyVersions([...rows, forged], { version: 2, fp: forged.fp }, settings).problem).toMatch(/not saved by an admin named in the project settings/);
    void head;
  });
});

describe("saving a new version", () => {
  const { rows, head } = saves({ user: "glass", policy: p1 });
  const state = v.readPolicyVersions(rows, head, settings);
  const save = (user: string, policy: unknown, expect_version = 1) => v.planPolicySave({ state, user, proposed: policy, expect_version, now: at(9) });

  it("lets an admin save, chaining to the version before", () => {
    const plan = save("ada", p2);
    expect(plan).toMatchObject({ ok: true, row: { version: 2, prev_fp: state.fp, saved_by: "ada" }, head: { version: 2 } });
    expect(plan.row.fp).toBe(v.policyFingerprint(state.fp, plan.row));
  });
  it("refuses everyone else, stale pages, no admin, removing yourself and no change", () => {
    expect(save("bo", p2)).toMatchObject({ ok: false, code: "NOT_ADMIN" });
    expect(save("ada", p2, 0)).toMatchObject({ ok: false, code: "STALE" });
    expect(save("ada", { ...p2, admins: [] })).toMatchObject({ ok: false, code: "NO_ADMIN" });
    expect(save("ada", { ...p2, admins: ["bo"] })).toMatchObject({ ok: false, code: "OWN_ADMIN" });
    expect(save("ada", p1)).toMatchObject({ ok: false, code: "UNCHANGED" });
    expect(save("ada", { ...p2, approvers: Array.from({ length: 120 }, (_, i) => `user-${i}-0123456789abcdef0123456789`) })).toMatchObject({ ok: false, code: "TOO_LONG" });
  });
  it("lets a settings admin save without being an admin in the table", () => {
    expect(save("glass", { ...p2, admins: ["ada"] })).toMatchObject({ ok: true });
  });
});

describe("FIN-API script-1 with the policy", () => {
  const block = readFileSync("build/tray/FIN-API.read-action.js", "utf8");
  const step = readFileSync("tray/FIN-API.read-action-step.js", "utf8");
  const run = (input: Record<string, unknown>) => {
    const sandbox: Record<string, any> = { exports: {} };
    vm.createContext(sandbox);
    new vm.Script(block + "\n\n" + step).runInContext(sandbox);
    return sandbox.exports.step(placed(signedStepInput(input)));
  };
  const PC = ["Y8QLGN-KYWAGX", "KAL5Y2-625X4B", "NGWDGV-D8EBGL", "KANY8B-GGWLZ2", "KG52KV-GW2452", "NN3YDL-3Q6OJ8", "YK6J6D-BKOA5J"];
  const asTable = (cells: Record<string, string>, id: number) => ({ id: String(id), properties: Object.fromEntries(PC.map((c, i) => [c, Object.values(cells)[i]])) });

  it("saves a first version, then hands it to decisions", () => {
    const save = run({ t: { body: { action: "policy_save", user: "glass", policy: p1, expect_version: 0, note: "first" } }, policy: settings, limit: "10000" });
    expect(save.action).toBe("policy_save");
    expect(save.policy_out).toMatchObject({ ok: true, head: { version: 1 }, event: { action: "policy_save", by: "glass", role: "admin", outcome: "recorded" } });
    expect(save.policy_out.record).toMatchObject({ version: 1, source: "table", you: { id: "glass", can_edit: true } });
    expect(Object.keys(save.policy_out.row)).toEqual(["version", "policy_json", "saved_by", "saved_at", "prev_fp", "fp", "note"]);
    const rows = [asTable(save.policy_out.row, 1)];
    const decide = run({ t: { body: { action: "decide", drive_item_id: "d", decision: "approve", decided_by: "bo" } },
      policy: settings, limit: "10000", policy_rows: rows, policy_head: save.policy_out.head });
    expect(JSON.parse(decide.decide_input.policy).approvers).toEqual(["bo"]);
    expect(decide.policy_problem).toBe("");
    const view = run({ t: { body: { action: "policy", user: "bo" } }, policy: settings, limit: "10000", policy_rows: rows, policy_head: save.policy_out.head });
    expect(view.policy_out.record).toMatchObject({ ok: true, version: 1, you: { role: "approver", can_edit: false }, limits: { USD: 10000 } });
  });

  it("maps Helix roles for the person deciding (decided_by), not only for user (2026-12-11 staging)", () => {
    // The app names the person in decided_by on a decision and checked_by on a check, never user.
    // Mapping roles only for user gave every decision a policy with no admin: every approval refused.
    const decide = run({ t: { body: { action: "decide", drive_item_id: "d", decision: "approve", decided_by: "glass", roles: ["admin"] } },
      policy: settings, limit: "10000" });
    expect(JSON.parse(decide.decide_input.policy).admins).toEqual(["glass"]);
    const none = run({ t: { body: { action: "decide", drive_item_id: "d", decision: "approve", decided_by: "glass", roles: [] } },
      policy: settings, limit: "10000" });
    expect(JSON.parse(none.decide_input.policy).admins).toEqual([]);
  });

  it("passes no policy to decisions when the table was tampered with, and records refused saves", () => {
    const save = run({ t: { body: { action: "policy_save", user: "glass", policy: p1, expect_version: 0 } }, policy: settings });
    const row = asTable({ ...save.policy_out.row, policy_json: JSON.stringify({ ...p1, admins: ["eve"] }) }, 1);
    const decide = run({ t: { body: { action: "decide", drive_item_id: "d", decision: "approve", decided_by: "eve" } },
      policy: settings, policy_rows: [row], policy_head: save.policy_out.head });
    expect(decide.decide_input.policy).toBe("");
    expect(decide.policy_problem).toMatch(/changed outside the app/);
    const refused = run({ t: { body: { action: "policy_save", user: "eve", policy: p1, expect_version: 1 } }, policy: settings, policy_rows: [row], policy_head: save.policy_out.head });
    expect(refused.policy_out).toMatchObject({ ok: false, code: "BROKEN", event: { outcome: "refused", by: "eve" } });
  });
});

describe("who handles rejections (policy.reject_owners)", async () => {
  const v: any = await import("../lib/validation.js");
  const base = { admins: ["ad"], approvers: ["mg"], reviewers: ["rv"] };
  it("keeps a manager or admin per reason, and refuses an AP user or an unknown reason", () => {
    expect(v.cleanPolicy({ ...base, reject_owners: { math: "mg", read_wrong: "ad", po_missing: "" } }).policy.reject_owners).toEqual({ math: "mg", read_wrong: "ad" });
    expect(v.cleanPolicy({ ...base, reject_owners: { math: "rv" } }).error).toMatch(/manager or admin/);
    expect(v.cleanPolicy({ ...base, reject_owners: { read_wrong: "mg" } }).error).toMatch(/an admin/);
    expect(v.cleanPolicy({ ...base, reject_owners: { nope: "mg" } }).error).toMatch(/Not a rejection reason/);
  });
  it("says who rejections now go to", () => {
    expect(v.policyChanges(base, { ...base, reject_owners: { math: "mg" } })).toContain('"Does not add up" rejections go to mg');
  });
});

describe("roles from Helix (2026-12-11)", () => {
  const base = () => v.readPolicyVersions([], null, JSON.stringify({ admins: ["glass"], approvers: ["old-mgr"], reviewers: "*", two_approvers_above: 10 }));
  it("takes who holds which role from the signed request, not the policy's lists", () => {
    const s = v.withHelixRoles(base(), "u1", ["manager", "rules_editor"]);
    expect(s.roles_from).toBe("helix");
    expect(s.policy).toMatchObject({ admins: [], approvers: ["u1"], reviewers: [], rules_editors: ["u1"] });
    const p = v.readApprovalPolicy(JSON.stringify(s.policy));
    expect(v.roleOf(p, "u1")).toBe("approver");
    expect(v.roleOf(p, "old-mgr")).toBe(null);
    expect(s.stored_policy.approvers).toEqual(["old-mgr"]);
  });
  it("maps each Helix role, admin highest, and ignores unknown roles", () => {
    const role = (roles: string[]) => v.roleOf(v.readApprovalPolicy(JSON.stringify(v.withHelixRoles(base(), "u1", roles).policy)), "u1");
    expect(role(["ap_user"])).toBe("reviewer");
    expect(role(["ap_user", "admin"])).toBe("admin");
    expect(role(["owner", "Admin"])).toBe(null);
  });
  it("refuses everything to a user with no role (fail closed); keeps the lists with no roles list", () => {
    const none = v.withHelixRoles(base(), "u1", []);
    expect(v.roleOf(v.readApprovalPolicy(JSON.stringify(none.policy)), "u1")).toBe(null);
    expect(v.withHelixRoles(base(), "u1", undefined)).toEqual(base());
    const broken = { ok: false, policy: null, problem: "x" };
    expect(v.withHelixRoles(broken, "u1", ["admin"])).toBe(broken);
  });
  it("shows the saved policy and the person's Helix role on the policy page", () => {
    const view = v.policyView(v.withHelixRoles(base(), "u1", ["admin"]), "u1", {});
    expect(view).toMatchObject({ roles_from: "helix", helix_roles: ["admin"], you: { role: "admin", can_edit: true, rules_editor: true } });
    expect(view.policy.approvers).toEqual(["old-mgr"]);
    expect(v.policyView(v.withHelixRoles(base(), "u2", []), "u2", {}).you).toMatchObject({ role: "", can_edit: false });
  });
  it("saves with the lists taken from Helix's roster: any Helix admin may save, the page cannot change who holds a role", () => {
    const s = v.withHelixRoles(base(), "u1", ["admin"]);
    const roster = { u1: ["admin"], u2: ["manager"], u3: ["ap_user", "rules_editor"] };
    const plan = v.planPolicySave({ state: s, user: "u1", expect_version: 0, now: at(1), roster,
      proposed: { admins: ["intruder"], approvers: [], reviewers: "*", two_approvers_above: 25, names: { u2: "Bo", intruder: "X" }, reject_owners: { po_mismatch: "u2" } } });
    expect(plan, JSON.stringify(plan)).toMatchObject({ ok: true });
    const saved = JSON.parse(plan.row.policy_json);
    expect(saved).toMatchObject({ admins: ["u1"], approvers: ["u2"], reviewers: ["u3"], rules_editors: ["u3"], two_approvers_above: 25, names: { u2: "Bo" } });
    expect(v.planPolicySave({ state: v.withHelixRoles(base(), "u2", ["manager"]), user: "u2", expect_version: 0, roster, proposed: { two_approvers_above: 5 } }))
      .toMatchObject({ ok: false, code: "NOT_ADMIN" });
  });
  it("checks rejection owners against Helix's role holders", () => {
    const s = v.withHelixRoles(base(), "u1", ["admin"]);
    const plan = v.planPolicySave({ state: s, user: "u1", expect_version: 0, roster: { u1: ["admin"], u4: ["ap_user"] },
      proposed: { two_approvers_above: 10, reject_owners: { po_mismatch: "u4" } } });
    expect(plan).toMatchObject({ ok: false, code: "BAD_POLICY" });
  });
});
