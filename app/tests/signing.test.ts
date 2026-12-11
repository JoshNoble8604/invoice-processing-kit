import { describe, it, expect } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import * as rules from "../lib/validation.js";

const v = rules as any;

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
  return { privateKey, pub: Buffer.from(raw).toString("base64") };
}

function signed(privateKey: any, kid: string, request: object, ts = Date.now()) {
  const payload = JSON.stringify(request);
  const sig = sign(null, Buffer.from(v.signedRequestMessage(kid, ts, payload), "utf8"), privateKey).toString("base64");
  return { signed: { kid, ts, payload, sig } };
}

describe("ED25519.verify (TweetNaCl subset)", () => {
  it("accepts Node's signatures and refuses any change to message, signature or key", () => {
    const { privateKey, pub } = keyPair();
    const pk = new Uint8Array(Buffer.from(pub, "base64"));
    for (const text of ["", "a", "héllo 👋 invoices", "x".repeat(1000)]) {
      const msg = v.utf8Bytes(text);
      const sig = new Uint8Array(sign(null, Buffer.from(text, "utf8"), privateKey));
      expect(v.ED25519.verify(msg, sig, pk)).toBe(true);
      const bad = sig.slice(); bad[10] ^= 1;
      expect(v.ED25519.verify(msg, bad, pk)).toBe(false);
      const other = v.utf8Bytes(text + "!");
      expect(v.ED25519.verify(other, sig, pk)).toBe(false);
    }
    const other = new Uint8Array(Buffer.from(keyPair().pub, "base64"));
    const sig = new Uint8Array(sign(null, Buffer.from("m"), privateKey));
    expect(v.ED25519.verify(v.utf8Bytes("m"), sig, other)).toBe(false);
    expect(v.ED25519.verify(v.utf8Bytes("m"), sig.slice(0, 63), pk)).toBe(false);
  });

  it("utf8Bytes and base64Bytes match Node", () => {
    const s = "Zoë — 1€ 𝄞";
    expect(Buffer.from(v.utf8Bytes(s)).equals(Buffer.from(s, "utf8"))).toBe(true);
    for (const b of [Buffer.from([]), Buffer.from([1]), Buffer.from([1, 2]), Buffer.from("any carnal pleas")]) {
      expect(Buffer.from(v.base64Bytes(b.toString("base64"))).equals(b)).toBe(true);
      expect(Buffer.from(v.base64Bytes(b.toString("base64url"))).equals(b)).toBe(true);
    }
    expect(v.base64Bytes("not base64!")).toBeNull();
  });
});

describe("verifySignedRequest", () => {
  const { privateKey, pub } = keyPair();
  const keys = JSON.stringify({ "app-1": pub });
  const req = { contract: v.FIN_API_CONTRACT, action: "decide", user: "u-1", decision: "approve" };

  it("returns the request when the signature, key, time and contract are right", () => {
    const now = Date.now();
    const r = v.verifySignedRequest(signed(privateKey, "app-1", req, now), keys, now + 1000);
    expect(r).toEqual({ ok: true, request: req });
    // keys may also arrive already parsed
    expect(v.verifySignedRequest(signed(privateKey, "app-1", req, now), { "app-1": pub }, now).ok).toBe(true);
  });

  it("fails closed", () => {
    const now = Date.now();
    const good = signed(privateKey, "app-1", req, now);
    const cases: [any, any, RegExp][] = [
      [good, "", /no app signing key/],
      [good, "{}", /no app signing key/],
      [good, "not json", /no app signing key/],
      [{ action: "decide", user: "anyone" }, keys, /Unsigned/],
      [signed(privateKey, "app-2", req, now), keys, /does not trust/],
      [signed(privateKey, "app-1", req, now - 6 * 60_000), keys, /too old/],
      [signed(privateKey, "app-1", req, now + 6 * 60_000), keys, /too old/],
      [{ signed: { ...good.signed, payload: good.signed.payload.replace("u-1", "u-2") } }, keys, /does not match/],
      [{ signed: { ...good.signed, ts: now + 1 } }, keys, /does not match/],
      [signed(keyPair().privateKey, "app-1", req, now), keys, /does not match/],
      [signed(privateKey, "app-1", { ...req, contract: 1 }, now), keys, /different releases/],
      [signed(privateKey, "app-1", [1, 2] as any, now), keys, /not an object/],
      [good, JSON.stringify({ "app-1": "short" }), /not a 32-byte/],
    ];
    for (const [body, k, why] of cases) {
      const r = v.verifySignedRequest(body, k, now);
      expect(r.ok, String(why)).toBe(false);
      expect(r.message).toMatch(why);
    }
  });

  it("trusts every configured key, so a key can be replaced without a gap", () => {
    const next = keyPair();
    const both = JSON.stringify({ "app-1": pub, "app-2": next.pub });
    const now = Date.now();
    expect(v.verifySignedRequest(signed(privateKey, "app-1", req, now), both, now).ok).toBe(true);
    expect(v.verifySignedRequest(signed(next.privateKey, "app-2", req, now), both, now).ok).toBe(true);
  });

  it("is quick enough for a Tray step", () => {
    const now = Date.now();
    const body = signed(privateKey, "app-1", { ...req, corrections: { note: "x".repeat(20_000) } }, now);
    const t = performance.now();
    for (let i = 0; i < 5; i++) expect(v.verifySignedRequest(body, keys, now).ok).toBe(true);
    expect((performance.now() - t) / 5).toBeLessThan(200);
  });
});
