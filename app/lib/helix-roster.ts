// Who may use this app and with which role, read from the Helix project itself: the people given
// access (Access Control > people) and the role assignments (Access Control > roles), through the
// Tray API credential (trayapi). The policy page lists them; a policy save sends them, signed, to
// FIN-API as the roster it checks names and rejection owners against (planPolicySave).

export type RosterMember = { id: string; name: string; roles: string[] };
export type Roster = { ok: boolean; message: string; all_workspace_members: boolean; members: RosterMember[] };

type Authed = { get(url: string, opts?: Record<string, unknown>): Promise<{ status: number; body?: unknown }> };

const asJson = (b: unknown): any => (typeof b === "string" ? (() => { try { return JSON.parse(b); } catch { return null; } })() : b);

/** The assignments list, whatever its exact shape: one row per user and role, or per user with roles. */
export function assignmentPairs(body: unknown): Array<{ id: string; name: string; role: string }> {
  const b = asJson(body);
  const list: any[] = Array.isArray(b?.assignments) ? b.assignments : Array.isArray(b?.elements) ? b.elements : Array.isArray(b) ? b : [];
  const out: Array<{ id: string; name: string; role: string }> = [];
  for (const a of list) {
    // Helix keeps an assignment to a role the config no longer declares, marked inert: it grants nothing.
    if (a?.inert === true) continue;
    const id = String(a?.userId ?? a?.user?.id ?? a?.principalId ?? a?.subject?.id ?? "");
    const name = String(a?.user?.name ?? a?.userName ?? a?.name ?? "");
    const roles: unknown[] = Array.isArray(a?.roles) ? a.roles : Array.isArray(a?.roleIds) ? a.roleIds : [a?.roleId ?? a?.role?.roleId ?? a?.role];
    for (const r of roles) {
      const role = String((r as any)?.roleId ?? r ?? "");
      if (id && role) out.push({ id, name, role });
    }
  }
  return out;
}

/** People with access merged with their roles: everyone holding a role, and everyone added by name. */
export function mergeRoster(access: unknown, assignments: unknown): RosterMember[] {
  const a = asJson(access);
  const byId = new Map<string, RosterMember>();
  for (const e of Array.isArray(a?.entries) ? a.entries : []) {
    const id = String(e?.user?.id ?? "");
    if (id) byId.set(id, { id, name: String(e?.user?.name ?? ""), roles: [] });
  }
  for (const p of assignmentPairs(assignments)) {
    const m = byId.get(p.id) ?? { id: p.id, name: p.name, roles: [] };
    if (!m.name && p.name) m.name = p.name;
    if (!m.roles.includes(p.role)) m.roles.push(p.role);
    byId.set(p.id, m);
  }
  return [...byId.values()].map((m) => ({ ...m, roles: m.roles.sort() }));
}

export async function helixRoster(ctx: { config?: Record<string, unknown>; http: { authed(alias: string): Authed } }): Promise<Roster> {
  const projectId = String((ctx.config as any)?.helixProjectId ?? "");
  if (!projectId) return { ok: false, message: "helixProjectId is not configured.", all_workspace_members: false, members: [] };
  const base = `https://api.tray.io/private/v1/helix/projects/${projectId}`;
  try {
    const api = ctx.http.authed("trayapi");
    const [acc, asg] = await Promise.all([api.get(`${base}/access`), api.get(`${base}/role-assignments`)]);
    if (acc.status !== 200) return { ok: false, message: `Access list answered ${acc.status}.`, all_workspace_members: false, members: [] };
    if (asg.status !== 200) return { ok: false, message: `Role assignments answered ${asg.status}.`, all_workspace_members: false, members: [] };
    return { ok: true, message: "", all_workspace_members: !!asJson(acc.body)?.mode?.allWorkspaceMembers, members: mergeRoster(acc.body, asg.body) };
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e), all_workspace_members: false, members: [] };
  }
}

/** user id -> Helix role ids, for FIN-API's planPolicySave. */
export const rosterRoles = (r: Roster) => Object.fromEntries(r.members.filter((m) => m.roles.length).map((m) => [m.id, m.roles]));
