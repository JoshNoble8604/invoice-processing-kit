// The one door to the Tray pipeline: FIN-API, an API Management operation in Tray.
//
// The app holds no invoice data of its own. Everything it shows comes from the Tray tables
// through FIN-API's "list" action, and every decision goes back through "decide" — so the
// pipeline, the reviewers and the record are one system, not two that can disagree.
//
// THE TOKEN IS NOT HERE. FIN-API is an API Management operation; the client token lives in
// a Tray authentication (HTTP Bearer Token) under the alias `finapi`, added per request.
// Nothing in this repository, its config or its logs holds the value.

export type BrokerResult = { status: number; body?: unknown };

export type FinApiContext = {
  config?: Record<string, unknown>;
  http: { authed(alias: string): { post(url: string, opts: Record<string, unknown>): Promise<BrokerResult> } };
};

export const FINAPI_ALIAS = "finapi";

/** Call FIN-API. Throws with FIN-API's own message on a refusal. */
export async function callFinApi<T>(ctx: FinApiContext, body: Record<string, unknown>, timeout = 60_000): Promise<T> {
  const url = String(ctx.config?.finApiUrl ?? "");
  if (!url) throw new Error("finApiUrl is not configured.");
  const res = await ctx.http.authed(FINAPI_ALIAS).post(url, {
    body,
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
  try { return JSON.parse(s); } catch { return { message: s.slice(0, 200) }; }
}
