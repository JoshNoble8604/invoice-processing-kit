import { describe, it, expect } from "vitest";
import { listFeedback, makeFeedback, saveFeedback } from "../lib/feedback";

// Suggestions for the app: one file each, filed by month, read back newest first.

function memoryFiles() {
  const store = new Map<string, string>();
  return {
    store,
    async put(path: string, data: string) { store.set(path, data); return {}; },
    async get(path: string) { const d = store.get(path); return d === undefined ? null : { data: Buffer.from(d) }; },
    // Immediate children of one folder only, like the platform's file storage.
    async list(prefix = "") {
      return { files: [...store.keys()].filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/")).map((path) => ({ path })) };
    },
  };
}

describe("feedback on the app", () => {
  it("keeps each suggestion as its own file in its month's folder, attributed to the signed-in user", async () => {
    const files = memoryFiles();
    const f = makeFeedback({ text: "  Show the vendor's last invoice beside this one ", area: "invoice", drive_item_id: "abc", via: "form" },
      "user-1", new Date("2026-11-10T12:00:00Z"), () => "r1");
    await saveFeedback(files, f);
    expect([...files.store.keys()]).toEqual(["feedback/2026-11/2026-11-10T12-00-00-000Z-r1.json"]);
    expect(f).toMatchObject({ by: "user-1", text: "Show the vendor's last invoice beside this one", area: "invoice", drive_item_id: "abc", via: "form" });
  });

  it("does not lose one of two suggestions sent at the same moment", async () => {
    const files = memoryFiles();
    const now = new Date("2026-11-10T12:00:00Z");
    await saveFeedback(files, makeFeedback({ text: "one", via: "form" }, "a", now));
    await saveFeedback(files, makeFeedback({ text: "two", via: "assistant" }, "b", now));
    expect((await listFeedback(files, 1, now)).map((f) => f.text).sort()).toEqual(["one", "two"]);
  });

  it("reads back the last months, newest first, and skips a file it cannot read", async () => {
    const files = memoryFiles();
    await saveFeedback(files, makeFeedback({ text: "October", via: "form" }, "a", new Date("2026-10-03T00:00:00Z")));
    await saveFeedback(files, makeFeedback({ text: "November", via: "form" }, "a", new Date("2026-11-02T00:00:00Z")));
    await saveFeedback(files, makeFeedback({ text: "Too old", via: "form" }, "a", new Date("2026-01-02T00:00:00Z")));
    files.store.set("feedback/2026-11/broken.json", "{not json");
    const got = await listFeedback(files, 3, new Date("2026-11-10T00:00:00Z"));
    expect(got.map((f) => f.text)).toEqual(["November", "October"]);
  });

  it("refuses an empty or overlong suggestion, and files an unknown area under other", () => {
    expect(() => makeFeedback({ text: "   ", via: "form" }, "a")).toThrow(/Say what/);
    expect(() => makeFeedback({ text: "x".repeat(2001), via: "form" }, "a")).toThrow(/2000/);
    expect(makeFeedback({ text: "x", area: "billing", via: "form" }, "a").area).toBe("other");
    expect(makeFeedback({ text: "x", via: "form" }, "").by).toBe("unidentified session");
  });
});
