// What reviewers would like the app to do, in their words, kept so it can be read back and
// acted on. Each suggestion is its own small file in the project's file storage, filed by
// month: feedback/2026-11/<time>-<random>.json. One file each means two people sending at
// once never overwrite each other (a single list in one key would lose one), and the month
// folders keep a listing short, because file storage lists one folder at a time and has no
// paging. Nothing here is invoice data: an invoice is named by its drive item id only.

export type FeedbackArea = "queue" | "invoice" | "checks" | "metrics" | "assistant" | "other";
export const AREAS: FeedbackArea[] = ["queue", "invoice", "checks", "metrics", "assistant", "other"];

export type Feedback = {
  id: string;
  at: string;
  /** The signed-in Tray user, as the platform says; never a name typed in the browser. */
  by: string;
  text: string;
  area: FeedbackArea;
  /** The invoice open when it was sent, if any. */
  drive_item_id: string | null;
  /** Typed into the form, or taken down by the Assistant in conversation. */
  via: "form" | "assistant";
};

export const MAX_TEXT = 2000;

type Files = {
  put(path: string, data: string, opts?: { contentType?: string }): Promise<unknown>;
  get(path: string): Promise<{ data: { toString(enc?: string): string } } | null>;
  list(prefix?: string, opts?: { limit?: number }): Promise<{ files: Array<{ path: string }> }>;
};

const month = (d: Date) => d.toISOString().slice(0, 7);

/** Tidy and check a suggestion before it is kept. Throws with a message a person can act on. */
export function makeFeedback(input: { text: string; area?: string; drive_item_id?: string | null; via: Feedback["via"] }, by: string, now = new Date(),
  rand = () => Math.random().toString(36).slice(2, 8)): Feedback {
  const text = String(input.text ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) throw new Error("Say what you would like the app to do.");
  if (text.length > MAX_TEXT) throw new Error(`Keep it under ${MAX_TEXT} characters.`);
  const area = (AREAS as string[]).includes(String(input.area)) ? input.area as FeedbackArea : "other";
  const at = now.toISOString();
  return { id: `${at.replace(/[:.]/g, "-")}-${rand()}`, at, by: by || "unidentified session", text, area,
    drive_item_id: input.drive_item_id ? String(input.drive_item_id).slice(0, 200) : null, via: input.via };
}

export async function saveFeedback(files: Files, f: Feedback): Promise<void> {
  await files.put(`feedback/${f.at.slice(0, 7)}/${f.id}.json`, JSON.stringify(f), { contentType: "application/json" });
}

/** The newest suggestions over the last `months` months, newest first. A file that cannot be read is skipped. */
export async function listFeedback(files: Files, months = 6, now = new Date()): Promise<Feedback[]> {
  const out: Feedback[] = [];
  for (let i = 0; i < months; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const { files: list } = await files.list(`feedback/${month(d)}/`, { limit: 1000 });
    const read = await Promise.all(list.filter((m) => m.path.endsWith(".json")).map(async (m) => {
      try {
        const r = await files.get(m.path);
        const f = r ? JSON.parse(r.data.toString("utf8")) : null;
        return f && typeof f.text === "string" ? f as Feedback : null;
      } catch { return null; }
    }));
    out.push(...read.filter((f): f is Feedback => !!f));
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}
