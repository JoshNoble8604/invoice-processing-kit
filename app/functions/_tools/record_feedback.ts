import { z } from "zod";
import { defineTool } from "@trayai/helix-sdk";
import { AREAS, MAX_TEXT, makeFeedback, saveFeedback } from "../../lib/feedback";

// Takes down a suggestion for the app that came up in conversation, in the person's words.
export default defineTool({
  name: "record_feedback",
  description:
    "Save a suggestion for improving this app (something the person would like it to do, or something that got in their way), " +
    "so the team building it can read it. Use the person's own words. Only call it after they have agreed to the wording you read back.",
  input: z.object({
    text: z.string().min(1).max(MAX_TEXT),
    area: z.enum(AREAS as [string, ...string[]]).default("other"),
    drive_item_id: z.string().max(200).optional(),
  }),
  handler: async (ctx) => {
    const who = String((ctx as any).userId ?? (ctx as any).identity?.user?.id ?? "");
    const f = makeFeedback({ ...ctx.input, via: "assistant" }, who);
    await saveFeedback((ctx as any).files(), f);
    return { saved: true, id: f.id };
  },
});
