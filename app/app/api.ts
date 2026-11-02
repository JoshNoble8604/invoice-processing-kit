// Calls to this app's own functions. The app sits behind Tray sign-in: a call that bounces to
// the authorize endpoint is the first hit of a fresh session, so it reloads once to complete
// the handshake, and only reports a problem if it bounces again.

const REAUTH_KEY = "finance_reauth_attempted";

export class SignInError extends Error {}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: "include", cache: "no-store", redirect: "manual", ...init,
      headers: { accept: "application/json", ...(init.headers ?? {}) } });
  } catch {
    throw new SignInError("Couldn't reach the app. Refresh, and check you're signed in to Tray.");
  }
  if (res.type === "opaqueredirect" || res.status === 0 || res.status === 302) {
    if (!sessionStorage.getItem(REAUTH_KEY)) {
      sessionStorage.setItem(REAUTH_KEY, "1");
      window.location.reload();
      await new Promise(() => {});
    }
    throw new SignInError("Your Tray session isn't authorised for this app. Sign in and retry.");
  }
  sessionStorage.removeItem(REAUTH_KEY);
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} failed (HTTP ${res.status})${text ? `: ${text.slice(0, 200)}` : ""}`);
  if (!(res.headers.get("content-type") ?? "").includes("application/json")) {
    throw new SignInError("Tray returned a sign-in page — you're signed out.");
  }
  return JSON.parse(text) as T;
}

export const getJson = <T,>(path: string) => request<T>(path, { method: "GET" });
export const postJson = <T,>(path: string, body: unknown) =>
  request<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
