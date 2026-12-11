import { describe, it, expect } from "vitest";
import * as rules from "../lib/validation.js";
import { FIN_API_CONTRACT, newSigningKey, signRequest, signingKey } from "../lib/signing";
import { signedBody } from "../lib/finapi";
import { mergeRoster, rosterRoles } from "../lib/helix-roster";

const v = rules as any;

function memKv() {
  const m = new Map<string, unknown>();
  return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, x: unknown) => void m.set(k, x) };
}

describe("app signing", () => {
  it("uses the same contract version as FIN-API", () => {
    expect(FIN_API_CONTRACT).toBe(v.FIN_API_CONTRACT);
  });

  it("signs requests FIN-API's checker accepts", () => {
    const key = newSigningKey();
    const now = Date.now();
    const body = signRequest(key, { action: "list" }, now);
    const r = v.verifySignedRequest(body, { [key.kid]: key.public_key }, now);
    expect(r).toEqual({ ok: true, request: { action: "list", contract: FIN_API_CONTRACT } });
  });

  it("keeps one key per store", async () => {
    const kv = memKv();
    const a = await signingKey(kv);
    expect((await signingKey(kv)).kid).toBe(a.kid);
    expect(a.kid).toMatch(/^app-[0-9a-f]{16}$/);
  });

  it("names the signed-in user in every who field, whatever the caller sent", async () => {
    const kv = memKv();
    const ctx: any = { kv: () => kv, identity: { user: { id: "u-real" } } };
    const body = await signedBody(ctx, { action: "decide", decided_by: "someone else", user: "x" });
    const req = JSON.parse(body.signed.payload);
    expect(req.decided_by).toBe("u-real");
    expect(req.user).toBe("u-real");
    expect("checked_by" in req).toBe(false);
  });

  it("keeps the caller's value when there is no session (scheduled runs)", async () => {
    const kv = memKv();
    const body = await signedBody({ kv: () => kv } as any, { action: "policy", user: "", roles: ["admin"] });
    const req = JSON.parse(body.signed.payload);
    expect(req.user).toBe("");
    expect("roles" in req).toBe(false);
  });

  it("signs the Helix roles of the signed-in user, never roles the caller sent", async () => {
    const kv = memKv();
    const ctx: any = { kv: () => kv, identity: { user: { id: "u1", roles: ["manager"] } } };
    const req = JSON.parse((await signedBody(ctx, { action: "decide", roles: ["admin"] })).signed.payload);
    expect(req.roles).toEqual(["manager"]);
    const none = JSON.parse((await signedBody({ kv: () => kv, identity: { user: { id: "u2" } } } as any, { action: "list" })).signed.payload);
    expect(none.roles).toEqual([]);
  });
});

describe("who holds which role, from Helix (lib/helix-roster.ts)", () => {
  const access = { mode: { allWorkspaceMembers: true }, entries: [{ user: { id: "a", name: "Ada" } }, { user: { id: "b", name: "Bo" } }] };
  it("merges people given access with their role assignments, in either shape", () => {
    const one = { assignments: [{ userId: "a", roleId: "admin" }, { userId: "a", roleId: "rules_editor" }, { user: { id: "c", name: "Cy" }, roleId: "manager" }] };
    expect(mergeRoster(access, one)).toEqual([
      { id: "a", name: "Ada", roles: ["admin", "rules_editor"] },
      { id: "b", name: "Bo", roles: [] },
      { id: "c", name: "Cy", roles: ["manager"] },
    ]);
    const grouped = { assignments: [{ user: { id: "b", name: "Bo" }, roles: [{ roleId: "ap_user" }] }] };
    expect(mergeRoster(access, grouped).find((m) => m.id === "b")!.roles).toEqual(["ap_user"]);
    expect(mergeRoster(null, { assignments: [] })).toEqual([]);
    // Helix's own shape (2026-12-11), and an inert assignment (role no longer declared) grants nothing.
    const live = { assignments: [{ user: { id: "a", name: "Ada" }, roleId: "admin", roleName: "Admin", inert: false },
      { user: { id: "b", name: "Bo" }, roleId: "supervisor", roleName: "Supervisor", inert: true }] };
    expect(mergeRoster(access, live).map((m) => [m.id, m.roles])).toEqual([["a", ["admin"]], ["b", []]]);
  });
  it("hands FIN-API only the people who hold a role", () => {
    const r = { ok: true, message: "", all_workspace_members: false, members: mergeRoster(access, { assignments: [{ userId: "a", roleId: "admin" }] }) };
    expect(rosterRoles(r)).toEqual({ a: ["admin"] });
  });
});
