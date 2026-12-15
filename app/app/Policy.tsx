import Help from "./Help";
import { useEffect, useMemo, useState } from "react";
import { getJson, postJson } from "./api";
import { REJECT_REASONS, reasonOf } from "@project/lib/rejections";
import type { Invoice } from "@project/lib/review";

// Approval policy: who may do what. Four roles: AP user (reviewer), manager (approver), rules
// editor, admin. FIN-API keeps each saved version as a row it never edits and refuses every
// approval if the record does not add up; this page only edits a draft and sends it. Approval
// limits are changed on the Rules page, so they are shown here, not edited.

type Role = "admin" | "approver" | "reviewer" | "";
type PolicyDoc = { admins: string[]; approvers: string[]; reviewers: "*" | string[]; two_approvers_above: number; names: Record<string, string>; rules_editors?: string[];
  /** Who handles each kind of rejection (reason code -> user id); unset: any manager (any admin for an admin's reason). */
  reject_owners?: Record<string, string> };
type HistoryEntry = { version: number; saved_by: string; saved_at: string; note: string; reset: boolean; changes: string[] };
export type PolicyView = {
  ok: boolean; source: "table" | "settings"; version: number; problem: string; policy: PolicyDoc | null;
  saved_by: string; saved_at: string; history: HistoryEntry[]; settings_admins: string[]; limits: Record<string, number>;
  you: { id: string; role: string; settings_admin: boolean; can_edit: boolean; rules_editor?: boolean };
  /** "helix": who holds which role is set on the Helix project's Access Control tab (2026-12-11). */
  roles_from?: "helix" | "policy"; helix_roles?: string[];
};
type Member = { id: string; name: string; roles?: string[] };

/** People as Helix has them: everyone holding one of the app's roles. */
function peopleFromHelix(members: Member[]): Person[] {
  return members.filter((m) => (m.roles ?? []).length).map((m) => {
    const r = m.roles ?? [];
    const role: Role = r.includes("admin") ? "admin" : r.includes("manager") ? "approver" : r.includes("ap_user") ? "reviewer" : "";
    return { id: m.id, name: m.name, role, rules: role === "admin" || r.includes("rules_editor") };
  });
}
type Person = { id: string; name: string; role: Role; rules: boolean };

/** What each role is called in the app. The stored names (reviewer, approver) are FIN-API's. */
export const ROLE_NAME: Record<string, string> = { reviewer: "AP user", approver: "Manager", admin: "Admin", "": "No invoice role" };
const ROLE_TEXT: Array<[string, string]> = [
  ["AP user", "works the queue: corrects and saves, checks reads, uploads, records bank call-backs, and approves an invoice once nothing holds it (no finding left, within the limit)"],
  ["Manager", "everything an AP user does, rejects, and approves past a finding with a reason, up to the limit"],
  ["Rules editor", "changes the Fields and Rules pages (mapping, limits, which findings only warn). Decides nothing unless also given an invoice role"],
  ["Admin", "everything: approves above the limit, changes this policy, fields and rules"],
];
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function when(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function peopleOf(p: PolicyDoc | null): Person[] {
  if (!p) return [];
  const name = (id: string) => p.names?.[id] ?? "";
  const editors = p.rules_editors ?? [];
  const list: Person[] = [
    ...p.admins.map((id) => ({ id, name: name(id), role: "admin" as Role, rules: true })),
    ...p.approvers.map((id) => ({ id, name: name(id), role: "approver" as Role, rules: editors.includes(id) })),
    ...(Array.isArray(p.reviewers) ? p.reviewers.map((id) => ({ id, name: name(id), role: "reviewer" as Role, rules: editors.includes(id) })) : []),
  ];
  editors.filter((id) => !list.some((x) => x.id === id)).forEach((id) => list.push({ id, name: name(id), role: "", rules: true }));
  return list;
}

export async function loadPolicy(): Promise<{ view: PolicyView | null; message: string }> {
  try {
    const r = await getJson<{ ok: boolean; message: string; view: PolicyView | null }>("/policy");
    return { view: r.view, message: r.ok ? "" : r.message };
  } catch (e) {
    return { view: null, message: (e as Error).message };
  }
}

export default function Policy({ invoices, limitsInForce, onBack, onChanged }: { invoices: Invoice[]; limitsInForce?: Record<string, number>; onBack: () => void; onChanged: (v: PolicyView) => void }) {
  const [view, setView] = useState<PolicyView | null>(null);
  const [error, setError] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [anyone, setAnyone] = useState(true);
  const [two, setTwo] = useState(10);
  const [owners, setOwners] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [add, setAdd] = useState<Person>({ id: "", name: "", role: "reviewer", rules: false });
  const [saving, setSaving] = useState(false);
  // People with access to this app in Helix Access Control, offered by name when adding someone.
  const [members, setMembers] = useState<Member[]>([]);
  const [membersRead, setMembersRead] = useState(false);
  const [membersNote, setMembersNote] = useState("");
  useEffect(() => {
    void getJson<{ ok: boolean; message: string; all_workspace_members: boolean; members: Member[] }>("/members")
      .then((r) => {
        if (!r.ok) { setMembersNote(`The access list could not be read (${r.message}); add people by user id.`); return; }
        setMembers(r.members);
        setMembersRead(true);
        if (r.all_workspace_members) setMembersNote("Everyone in the Tray workspace can open the app, but only people holding a role can use it; the people listed are those with a role or added by name in Access Control.");
      })
      .catch((e) => setMembersNote(`The access list could not be read (${(e as Error).message}); add people by user id.`));
  }, []);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  function show(v: PolicyView) {
    setView(v);
    setPeople(peopleOf(v.policy));
    setAnyone(v.policy ? v.policy.reviewers === "*" : true);
    setTwo(v.policy?.two_approvers_above ?? 10);
    setOwners(v.policy?.reject_owners ?? {});
    onChanged(v);
  }
  async function refresh() {
    const r = await loadPolicy();
    if (r.view) show(r.view);
    setError(r.message);
  }
  useEffect(() => { void refresh(); }, []);
  // Roles from Helix: the people are Helix's role holders, whatever the policy's saved lists say.
  const helix = view?.roles_from === "helix";
  useEffect(() => { if (helix && membersRead) setPeople(peopleFromHelix(members)); }, [helix, membersRead, members, view]);

  // People seen deciding invoices, to add without copying ids from elsewhere.
  const seen = useMemo(() => {
    const ids = new Set<string>();
    invoices.forEach((i) => (i.validation?.decisions ?? []).forEach((d) => { if (d.by && ID_RE.test(d.by)) ids.add(d.by); }));
    people.forEach((p) => ids.delete(p.id));
    return [...ids];
  }, [invoices, people]);

  const nameOf = (id: string) => people.find((p) => p.id === id)?.name || view?.policy?.names?.[id] || "";
  const label = (id: string) => (nameOf(id) ? `${nameOf(id)} (${id.slice(0, 8)}…)` : id) + (id === view?.you.id ? " (you)" : "");
  const editable = !!view?.you.can_edit;
  // Who holds a role is changed in Helix, not here.
  const editPeople = editable && !helix;
  const draft: PolicyDoc = {
    admins: people.filter((p) => p.role === "admin").map((p) => p.id),
    approvers: people.filter((p) => p.role === "approver").map((p) => p.id),
    reviewers: anyone ? "*" : people.filter((p) => p.role === "reviewer").map((p) => p.id),
    two_approvers_above: two,
    names: Object.fromEntries(people.filter((p) => p.name.trim()).map((p) => [p.id, p.name.trim()])),
    rules_editors: people.filter((p) => p.rules && p.role !== "admin").map((p) => p.id),
    // Only owners who still hold a role that may handle the reason.
    reject_owners: Object.fromEntries(Object.entries(owners).filter(([code, id]) => {
      const p = people.find((x) => x.id === id);
      return !!p && (p.role === "admin" || (p.role === "approver" && reasonOf(code).owner_role === "approver"));
    })),
  };
  const roleless = !helix && people.some((p) => !p.role && !p.rules);
  const noAdmin = !helix && draft.admins.length === 0;
  const dropsSelf = !helix && !!view && !view.you.settings_admin && !draft.admins.includes(view.you.id);

  function addPerson() {
    const id = add.id.trim();
    if (!ID_RE.test(id)) { setResult({ ok: false, text: "That is not a user id (letters, digits, - and _)." }); return; }
    setPeople((list) => [...list.filter((p) => p.id !== id), { ...add, id, name: add.name.trim() }]);
    setAdd({ id: "", name: "", role: "reviewer", rules: false });
    setResult(null);
  }

  async function save() {
    if (!view) return;
    setSaving(true);
    setResult(null);
    try {
      const r = await postJson<{ ok: boolean; message: string; view: PolicyView | null }>("/policy", { policy: draft, expect_version: view.version, note });
      setResult({ ok: r.ok, text: r.message || (r.ok ? "Saved." : "Not saved.") });
      if (r.view) show(r.view);
      if (r.ok) setNote("");
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="metrics policy">
      <div className="metrics-head">
        <h1>Approval policy <Help title="Approval policy">
          <p>Who may do what with an invoice.</p>
          <ul>
            <li><strong>AP user</strong>: works the queue, corrects reads, uploads, and approves an invoice once nothing holds it and it is within the limit.</li>
            <li><strong>Manager</strong>: everything an AP user does, plus rejecting, and approving past a finding with a reason, up to the limit.</li>
            <li><strong>Admin</strong>: everything, including this page.</li>
            <li><strong>Rules editor</strong>: may change the fields and rules, whatever their invoice role.</li>
          </ul>
          <p>Whoever changed a field that decides who is paid or how much (vendor, amounts, bank details, remit-to address) may not approve that invoice. Far above the limit, it needs two approvers. If the policy fails its check, approvals stop until it is fixed: the app never guesses who may approve.</p>
        </Help></h1>
        {view && (
          <p className="muted small">
            {view.source === "settings"
              ? "Taken from the project settings: no version has been saved here yet."
              : `Version ${view.version}${view.saved_by ? `, saved by ${label(view.saved_by)}` : ""}${view.saved_at ? ` on ${when(view.saved_at)}` : ""}.`}
            {" "}You are {view.you.role ? `${view.you.role === "admin" || view.you.role === "reviewer" ? "an" : "a"} ${ROLE_NAME[view.you.role]}` : "not in an invoice role"}
            {view.you.rules_editor && view.you.role !== "admin" ? ", and may change fields and rules" : ""}
            {view.you.settings_admin ? ", and an admin named in the project settings" : ""}.
          </p>
        )}
      </div>

      {error && <div className="banner error" role="alert">{error}</div>}
      {view && !view.ok && (
        <div className="banner error" role="alert">
          <strong>Approvals are stopped.</strong> The policy record failed its check: {view.problem}{" "}
          {view.you.settings_admin ? "Review the people below and save to restart it." : "An admin named in the project settings must save it again."}
        </div>
      )}
      {result && <div className={`banner ${result.ok ? "ok" : "error"}`} role="status">{result.text}</div>}

      {view && (
        <div className="metrics-grid">
          <section className="panel">
            <h2>People</h2>
            <table className="people">
              <thead><tr><th>Name</th><th>User id</th><th>Invoice role</th><th>Fields and rules</th><th /></tr></thead>
              <tbody>
                {people.map((p, i) => (
                  <tr key={p.id}>
                    <td>{editPeople
                      ? <input aria-label={`Name for ${p.id}`} value={p.name} maxLength={80} placeholder="Name"
                          onChange={(e) => setPeople((l) => l.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                      : p.name || <span className="muted">—</span>}</td>
                    <td><code title={p.id}>{p.id.slice(0, 8)}…</code>{p.id === view.you.id && <span className="muted"> (you)</span>}</td>
                    <td>{editPeople
                      ? <select aria-label={`Role for ${p.id}`} value={p.role}
                          onChange={(e) => setPeople((l) => l.map((x, j) => (j === i ? { ...x, role: e.target.value as Role } : x)))}>
                          <option value="admin">Admin</option><option value="approver">Manager</option><option value="reviewer">AP user</option><option value="">No invoice role</option>
                        </select>
                      : ROLE_NAME[p.role]}</td>
                    <td>{p.role === "admin" ? <span className="muted">Yes (admin)</span> : editPeople
                      ? <label className="check-line"><input type="checkbox" checked={p.rules} aria-label={`${p.id} may change fields and rules`}
                          onChange={(e) => setPeople((l) => l.map((x, j) => (j === i ? { ...x, rules: e.target.checked } : x)))} /> Rules editor</label>
                      : p.rules ? "Rules editor" : <span className="muted">—</span>}</td>
                    <td className="row-action">{editPeople && <button className="ghost small" onClick={() => setPeople((l) => l.filter((_, j) => j !== i))}>Remove</button>}</td>
                  </tr>
                ))}
                {!people.length && <tr><td colSpan={5} className="muted">{helix ? (membersRead ? "Nobody holds a role yet." : membersNote || "Reading who holds a role…") : "Nobody is listed."}</td></tr>}
              </tbody>
            </table>

            {helix && (
              <p className="small">
                Roles are given on this app's <strong>Access Control</strong> tab in Helix: AP user, Manager, Rules editor or Admin.
                Someone with no role can't use the app. A change applies on their next request, with no redeploy.
              </p>
            )}
            {editPeople && (
              <div className="add-person">
                {members.some((m) => !people.some((p) => p.id === m.id)) && (
                  <select aria-label="Someone with access to this app" value=""
                    onChange={(e) => { const m = members.find((x) => x.id === e.target.value); if (m) setAdd({ ...add, id: m.id, name: m.name }); }}>
                    <option value="">Pick someone with access…</option>
                    {members.filter((m) => !people.some((p) => p.id === m.id)).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                )}
                <input aria-label="User id" placeholder="User id" value={add.id} list="seen-ids"
                  onChange={(e) => setAdd({ ...add, id: e.target.value })} />
                <datalist id="seen-ids">{seen.map((id) => <option key={id} value={id}>Seen deciding invoices</option>)}</datalist>
                <input aria-label="Name" placeholder="Name" value={add.name} maxLength={80} onChange={(e) => setAdd({ ...add, name: e.target.value })} />
                <select aria-label="Invoice role" value={add.role} onChange={(e) => setAdd({ ...add, role: e.target.value as Role })}>
                  <option value="reviewer">AP user</option><option value="approver">Manager</option><option value="admin">Admin</option><option value="">No invoice role</option>
                </select>
                <label className="check-line"><input type="checkbox" checked={add.rules || add.role === "admin"} disabled={add.role === "admin"}
                  onChange={(e) => setAdd({ ...add, rules: e.target.checked })} /> Rules editor</label>
                <button className="ghost" onClick={addPerson} disabled={!add.id.trim()}>Add</button>
              </div>
            )}
            <p className="muted small">
              Your user id is <code>{view.you.id || "unknown"}</code>{view.you.id && <> <button className="link" onClick={() => void navigator.clipboard?.writeText(view.you.id)}>copy</button></>}.
              {helix ? "Someone without a role can send theirs to an admin, who gives them one in Helix." : "Someone who is not listed can send theirs to an admin from this page."}
              {membersNote && <> {membersNote}</>}
            </p>
            <ul className="muted small role-list">{ROLE_TEXT.map(([r, t]) => <li key={r}><strong>{r}:</strong> {t}</li>)}</ul>
          </section>

          <section className="panel">
            <h2>Rules</h2>
            {!helix && (
              <label className="check-line">
                <input type="checkbox" checked={anyone} disabled={!editable} onChange={(e) => setAnyone(e.target.checked)} />
                <span>Anyone signed in to the app is an AP user (otherwise only the people listed)</span>
              </label>
            )}
            <label className="field-line">
              <span>Two approvals, one of them an admin's, above</span>
              <input type="number" min={1} max={1000} step={1} value={two} disabled={!editable}
                onChange={(e) => setTwo(Number(e.target.value))} style={{ width: 80 }} />
              <span>× the approval limit</span>
            </label>
            <h2>Approval limits</h2>
            <table className="limits"><tbody>
              {Object.entries(limitsInForce ?? view.limits).map(([c, n]) => <tr key={c}><td>{c}</td><td>{n.toLocaleString()}</td></tr>)}
            </tbody></table>
            <p className="muted small">Changed on the Rules page by a rules editor or an admin, and applied when an invoice is read and when it is approved.</p>

            {editable && (
              <div className="save-line">
                <input aria-label="Why" placeholder="Why (kept in the history)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
                <button className="primary" onClick={() => void save()} disabled={saving || noAdmin || dropsSelf || roleless}>{saving ? "Saving…" : "Save new version"}</button>
                {roleless && <span className="muted small">Give everyone listed an invoice role or the rules editor box.</span>}
                {noAdmin && <span className="muted small">Keep at least one admin.</span>}
                {dropsSelf && <span className="muted small">You cannot take away your own admin role.</span>}
              </div>
            )}
          </section>

          <section className="panel wide">
            <h2>Who handles rejections</h2>
            <p className="muted small">Each rejection goes to the person chosen for its reason, who resolves it with what was done.
              Left as "any manager", every manager sees it in Rejections to resolve. The read-too-wrong reason goes to admins.</p>
            <table className="owners">
              <tbody>
                {REJECT_REASONS.filter((r) => !r.closes).map((r) => {
                  const choices = people.filter((p) => p.role === "admin" || (p.role === "approver" && r.owner_role === "approver"));
                  return (
                    <tr key={r.code}>
                      <td>{r.label}{r.agent ? <small className="muted"> · agent drafts the follow-up</small> : null}</td>
                      <td>
                        <select disabled={!editable} value={owners[r.code] ?? ""}
                          onChange={(e) => setOwners((o) => { const n = { ...o }; if (e.target.value) n[r.code] = e.target.value; else delete n[r.code]; return n; })}>
                          <option value="">{r.owner_role === "admin" ? "Any admin" : "Any manager"}</option>
                          {choices.map((p) => <option key={p.id} value={p.id}>{p.name || p.id}{p.role === "admin" ? " (admin)" : ""}</option>)}
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
          <section className="panel wide">
            <h2>History</h2>
            {view.history.length ? (
              <ul className="reasons history">
                {view.history.map((h) => (
                  <li key={`${h.version}-${h.saved_at}`}>
                    <span><strong>Version {h.version}</strong>{h.reset ? " (restarted)" : ""}: {h.changes.length ? h.changes.join("; ") : "no change in people"}
                      {h.note && <span className="muted"> · {h.note}</span>}</span>
                    <span className="muted small">{label(h.saved_by)} · {when(h.saved_at)}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="muted">No versions saved yet.</p>}
            <p className="muted small">Each save is a new row that is never edited, and every save or refusal is in the audit log.</p>
          </section>
        </div>
      )}
    </main>
  );
}
