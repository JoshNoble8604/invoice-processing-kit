// Refuse a state-changing request that a page on another site could have sent. Every
// *.helix-app.ai project host is same-site with every other, so the session cookie rides along
// on a form another project posts here. The app only ever sends JSON from its own pages
// (app/api.ts postJson): a browser marks those Sec-Fetch-Site same-origin, and a cross-site page
// cannot send application/json without a CORS preflight this app never answers.

type Ctx = { headers: Record<string, string | undefined>; error: (status: number, message: string) => never };

export function refuseCrossSite(ctx: Ctx): void {
  const site = String(ctx.headers["sec-fetch-site"] ?? "").toLowerCase();
  if (site && site !== "same-origin" && site !== "none") ctx.error(403, "Cross-site request refused.");
  const type = String(ctx.headers["content-type"] ?? "").toLowerCase();
  if (!type.startsWith("application/json")) ctx.error(415, "Send the request as JSON.");
}
