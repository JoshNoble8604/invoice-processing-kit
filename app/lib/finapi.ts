// The one door to the Tray pipeline: FIN-API, an API Management operation in Tray.
//
// The app holds no invoice data of its own. Everything it shows comes from the Tray tables
// through FIN-API's "list" action, and every decision goes back through "decide" — so the
// pipeline, the reviewers and the record are one system, not two that can disagree.
//
// THE TOKEN IS NOT HERE. FIN-API is an API Management operation; the client token lives in
// a Tray authentication (HTTP Bearer Token) under the alias `finapi`, added per request.
// Nothing in this repository, its config or its logs holds the value.

import { sessionRoles, sessionUser, signRequest, signingKey } from "./signing";

export type BrokerResult = { status: number; body?: unknown };

export type FinApiContext = {
  config?: Record<string, unknown>;
  kv(): { getItem(k: string): Promise<unknown>; setItem(k: string, v: unknown): Promise<void> };
  identity?: { user?: { id?: string; roles?: string[] } } | null;
  http: { authed(alias: string): { post(url: string, opts: Record<string, unknown>): Promise<BrokerResult> } };
};

export const FINAPI_ALIAS = "finapi";

/** The fields FIN-API attributes a request to. The app fills them from the session. */
export const WHO_FIELDS = ["user", "decided_by", "checked_by"] as const;

/**
 * The request as FIN-API receives it: signed, with every field naming who acts set from the
 * signed-in session, and the roles Helix gave that person on this app (helix.config.ts `roles`,
 * assigned on the project's Access Control tab), which FIN-API uses instead of the approval
 * policy's own lists. Without a session (a scheduled run) the caller's own values stay and no
 * roles are sent.
 */
export async function signedBody(ctx: FinApiContext, body: Record<string, unknown>, now = Date.now()) {
  const who = sessionUser(ctx);
  const request: Record<string, unknown> = { ...body };
  delete request.roles;
  if (who) {
    for (const f of WHO_FIELDS) if (f in request) request[f] = who;
    request.roles = sessionRoles(ctx);
  }
  return signRequest(await signingKey(ctx.kv()), request, now);
}

/** Call FIN-API. Throws with FIN-API's own message on a refusal. */
export async function callFinApi<T>(ctx: FinApiContext, body: Record<string, unknown>, timeout = 60_000): Promise<T> {
  const url = String(ctx.config?.finApiUrl ?? "");
  if (!url) throw new Error("finApiUrl is not configured.");
  const res = await ctx.http.authed(FINAPI_ALIAS).post(url, {
    body: await signedBody(ctx, body),
    headers: { "content-type": "application/json" },
    timeout,
  });
  const data = (typeof res.body === "string" ? safeJson(res.body) : res.body) as any;
  if (res.status < 200 || res.status >= 300) {
    throw new Error(data?.message ? `FIN-API: ${data.message}` : `FIN-API returned HTTP ${res.status}`);
  }
  return data as T;
}

function safeJson(s: string): unknown {
  // A reply that is not JSON comes from the gateway, not FIN-API: never pass its text on.
  try { return JSON.parse(s); } catch { return { message: "FIN-API sent a reply that could not be read." }; }
}
