import { describe, it, expect } from "vitest";
import * as rules from "../lib/validation.js";
import { FIN_API_CONTRACT, newSigningKey, signRequest, signingKey } from "../lib/signing";
import { signedBody } from "../lib/finapi";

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
    const body = await signedBody({ kv: () => kv } as any, { action: "policy", user: "" });
    expect(JSON.parse(body.signed.payload).user).toBe("");
  });
});
