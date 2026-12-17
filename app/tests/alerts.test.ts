import { describe, it, expect } from "vitest";
import { alertsFor, limitsFrom, logNew, postNew, LOGGED_KEY, type Snapshot } from "../lib/alerts";

// Alerts: what someone should look at without being asked, logged once each by the watcher.
const now = Date.parse("2026-12-10T12:00:00Z");
const mins = (m: number) => new Date(now - m * 60_000).toISOString();
const limits = limitsFrom({});
const quiet: Snapshot = {
  list: { ok: true, invoices: [], in_flight: [] },
  policy: { ok: true }, fields: { ok: true }, inbox: [],
};
const ids = (s: Partial<Snapshot>) => alertsFor({ ...quiet, ...s }, limits, now).map((a) => a.id.split(":")[0] + ":" + a.level);

describe("alertsFor", () => {
  it("is quiet when nothing is wrong", () => {
    expect(alertsFor(quiet, limits, now)).toEqual([]);
  });

  it("flags a failed file for a week and a file reading past the stall limit", () => {
    const in_flight = [
      { drive_item_id: "a", file_name: "a.pdf", status: "failed", claimed_at: mins(60), note: "not a PDF" },
      { drive_item_id: "b", file_name: "b.pdf", status: "failed", claimed_at: mins(8 * 1440) },
      { drive_item_id: "c", file_name: "c.pdf", status: "processing", claimed_at: mins(50) },
      { drive_item_id: "d", file_name: "d.pdf", status: "processing", claimed_at: mins(5) },
    ];
    const out = alertsFor({ ...quiet, list: { ok: true, invoices: [], in_flight } }, limits, now);
    expect(out.map((a) => a.file)).toEqual(["a", "c"]);
    expect(out[0].text).toMatch(/a\.pdf could not be read: not a PDF/);
    expect(out[1].text).toMatch(/50 minutes/);
  });

  it("counts invoices waiting too long for a person, naming the oldest", () => {
    const invoices = [
      { drive_item_id: "1", file_name: "old.pdf", review_state: "pending", processed_at: mins(5 * 1440) },
      { drive_item_id: "2", file_name: "mid.pdf", review_state: "awaiting_approval", processed_at: mins(4 * 1440) },
      { drive_item_id: "3", file_name: "new.pdf", review_state: "pending", processed_at: mins(60) },
      { drive_item_id: "4", file_name: "done.pdf", review_state: "approved", processed_at: mins(9 * 1440) },
    ];
    const [a] = alertsFor({ ...quiet, list: { ok: true, invoices, in_flight: [] } }, limits, now);
    expect(a.level).toBe("warn");
    expect(a.text).toMatch(/^2 invoices have waited more than 3 days.*old\.pdf, 5 days/);
  });

  it("chases a rejection left open, never a resolved one", () => {
    const rej = (status: string, at: string) => ({ rejection: { code: "po_missing", label: "PO missing", status, at, owner: "u-1", owner_role: "manager" } });
    const invoices = [
      { drive_item_id: "r1", file_name: "late.pdf", review_state: "rejected", validation: rej("open", mins(4 * 1440)) },
      { drive_item_id: "r2", file_name: "fresh.pdf", review_state: "rejected", validation: rej("open", mins(60)) },
      { drive_item_id: "r3", file_name: "done.pdf", review_state: "rejected", validation: rej("resolved", mins(9 * 1440)) },
    ];
    const out = alertsFor({ ...quiet, list: { ok: true, invoices, in_flight: [] } }, limits, now);
    expect(out).toHaveLength(1);
    expect(out[0].file).toBe("r1");
    expect(out[0].text).toMatch(/^1 rejection has been open more than 3 days; the oldest, late\.pdf \(PO missing\), 4 days, is with u-1/);
    expect(limitsFrom({ alertRejectionDays: 1 }).rejectDays).toBe(1);
  });

  it("treats a source it cannot read as an alert, never as quiet", () => {
    expect(ids({ list: { error: "timeout" } })).toEqual(["finapi:error"]);
    expect(ids({ list: { ok: false, message: "x", invoices: [], in_flight: [] } })).toEqual(["finapi:error"]);
    expect(ids({ inbox: { error: "403" }, policy: { error: "x" } })).toEqual(["policy:warn", "inbox:warn"]);
  });

  it("flags broken settings, a truncated queue, damaged rows and a stuck inbox", () => {
    expect(ids({ policy: { ok: false, problem: "fingerprint" }, fields: { ok: false, problem: "chain" } })).toEqual(["policy:error", "fields:error"]);
    expect(ids({ list: { ok: true, truncated: true, invoices: [{ drive_item_id: "z", file_name: "z.pdf", parse_error: true }], in_flight: [] } }))
      .toEqual(["unreadable:warn", "list:error"]);
    expect(ids({ inbox: [{ name: "x.pdf", created: mins(30) }] })).toEqual([]);
    expect(ids({ inbox: [{ name: "x.pdf", created: mins(180) }] })).toEqual(["inbox:error"]);
  });

  it("reads limits from config", () => {
    expect(limitsFrom({ alertWaitDays: 1, alertStallMinutes: "x" })).toMatchObject({ waitDays: 1, stallMinutes: 45 });
  });
});

describe("logNew", () => {
  it("logs each alert once, and again if it clears and comes back", async () => {
    const store = new Map<string, unknown>();
    const kv = { getItem: async (k: string) => store.get(k) ?? null, setItem: async (k: string, v: unknown) => void store.set(k, v) };
    const lines: string[] = [];
    const log = { error: (m: string) => lines.push(m), warn: (m: string) => lines.push(m) };
    const a = { id: "x", level: "error" as const, text: "X" };
    expect(await logNew(kv, log, [a])).toHaveLength(1);
    expect(await logNew(kv, log, [a])).toHaveLength(0);
    await logNew(kv, log, []);
    expect(store.get(LOGGED_KEY)).toEqual([]);
    expect(await logNew(kv, log, [a])).toHaveLength(1);
    expect(lines).toEqual(["ALERT X", "ALERT X"]);
  });
});

describe("postNew", () => {
  const mem = () => { const m = new Map<string, unknown>(); return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: unknown) => { m.set(k, v); } }; };
  const a = { id: "a", level: "error" as const, text: "File <x> failed" };
  const b = { id: "b", level: "warn" as const, text: "Waiting 4 days" };
  it("posts new alerts once, escaped", async () => {
    const kv = mem(); const sent: string[] = [];
    expect(await postNew(kv, async (h) => { sent.push(h); }, [a])).toHaveLength(1);
    expect(await postNew(kv, async (h) => { sent.push(h); }, [a])).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("File &lt;x&gt; failed");
  });
  it("does not remember a failed post", async () => {
    const kv = mem();
    await expect(postNew(kv, async () => { throw new Error("teams down"); }, [a])).rejects.toThrow();
    const sent: string[] = [];
    expect(await postNew(kv, async (h) => { sent.push(h); }, [a, b])).toHaveLength(2);
  });
  it("posts again an alert that cleared and came back", async () => {
    const kv = mem(); let n = 0; const send = async () => { n++; };
    await postNew(kv, send, [a]); await postNew(kv, send, []); await postNew(kv, send, [a]);
    expect(n).toBe(2);
  });
});
