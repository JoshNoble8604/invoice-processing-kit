import { useEffect, useMemo, useState } from "react";
import { getJson, postJson } from "./api";
import type { Invoice } from "@project/lib/review";

// Approval policy: who may correct, approve and administer invoices. FIN-API keeps each saved
// version as a row it never edits and refuses every approval if the record does not add up;
// this page only edits a draft and sends it. Approval limits are set at intake (project
// settings), so they are shown here, not edited.

type Role = "admin" | "approver" | "reviewer";
type PolicyDoc = { admins: string[]; approvers: string[]; reviewers: "*" | string[]; two_approvers_above: number; names: Record<string, string> };
type HistoryEntry = { version: number; saved_by: string; saved_at: string; note: string; reset: boolean; changes: string[] };
export type PolicyView = {
  ok: boolean; source: "table" | "settings"; version: number; problem: string; policy: PolicyDoc | null;
  saved_by: string; saved_at: string; history: HistoryEntry[]; settings_admins: string[]; limits: Record<string, number>;
  you: { id: string; role: string; settings_admin: boolean; can_edit: boolean };
};
type Person = { id: string; name: string; role: Role };

const ROLE_TEXT: Record<Role, string> = {
  reviewer: "Reviewer: corrects and saves, records bank call-backs",
  approver: "Approver: approves up to the limit, rejects",
  admin: "Admin: approves any amount, changes this policy",
};
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function when(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function peopleOf(p: PolicyDoc | null): Person[] {
  if (!p) return [];
  const name = (id: string) => p.names?.[id] ?? "";
  return [
    ...p.admins.map((id) => ({ id, name: name(id), role: "admin" as Role })),
    ...p.approvers.map((id) => ({ id, name: name(id), role: "approver" as Role })),
    ...(Array.isArray(p.reviewers) ? p.reviewers.map((id) => ({ id, name: name(id), role: "reviewer" as Role })) : []),
  ];
}

export async function loadPolicy(): Promise<{ view: PolicyView | null; message: string }> {
  try {
    const r = await getJson<{ ok: boolean; message: string; view: PolicyView | null }>("/policy");
    return { view: r.view, message: r.ok ? "" : r.message };
  } catch (e) {
    return { view: null, message: (e as Error).message };
  }
}

export default function Policy({ invoices, onBack, onChanged }: { invoices: Invoice[]; onBack: () => void; onChanged: (v: PolicyView) => void }) {
  const [view, setView] = useState<PolicyView | null>(null);
  const [error, setError] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [anyone, setAnyone] = useState(true);
  const [two, setTwo] = useState(10);
  const [note, setNote] = useState("");
  const [add, setAdd] = useState<Person>({ id: "", name: "", role: "reviewer" });
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  function show(v: PolicyView) {
    setView(v);
    setPeople(peopleOf(v.policy));
    setAnyone(v.policy ? v.policy.reviewers === "*" : true);
    setTwo(v.policy?.two_approvers_above ?? 10);
    onChanged(v);
  }
  async function refresh() {
    const r = await loadPolicy();
    if (r.view) show(r.view);
    setError(r.message);
  }
  useEffect(() => { void refresh(); }, []);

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
  const draft: PolicyDoc = {
    admins: people.filter((p) => p.role === "admin").map((p) => p.id),
    approvers: people.filter((p) => p.role === "approver").map((p) => p.id),
    reviewers: anyone ? "*" : people.filter((p) => p.role === "reviewer").map((p) => p.id),
    two_approvers_above: two,
    names: Object.fromEntries(people.filter((p) => p.name.trim()).map((p) => [p.id, p.name.trim()])),
  };
  const noAdmin = draft.admins.length === 0;
  const dropsSelf = !!view && !view.you.settings_admin && !draft.admins.includes(view.you.id);

  function addPerson() {
    const id = add.id.trim();
    if (!ID_RE.test(id)) { setResult({ ok: false, text: "That is not a user id (letters, digits, - and _)." }); return; }
    setPeople((list) => [...list.filter((p) => p.id !== id), { ...add, id, name: add.name.trim() }]);
    setAdd({ id: "", name: "", role: "reviewer" });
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
        <button className="link" onClick={onBack}>← Back to the queue</button>
        <h1>Approval policy</h1>
        {view && (
          <p className="muted small">
            {view.source === "settings"
              ? "Taken from the project settings: no version has been saved here yet."
              : `Version ${view.version}${view.saved_by ? `, saved by ${label(view.saved_by)}` : ""}${view.saved_at ? ` on ${when(view.saved_at)}` : ""}.`}
            {" "}You are {view.you.role ? `${view.you.role === "admin" ? "an" : "a"} ${view.you.role}` : "not on this policy"}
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
              <thead><tr><th>Name</th><th>User id</th><th>Role</th><th /></tr></thead>
              <tbody>
                {people.map((p, i) => (
                  <tr key={p.id}>
                    <td>{editable
                      ? <input aria-label={`Name for ${p.id}`} value={p.name} maxLength={80} placeholder="Name"
                          onChange={(e) => setPeople((l) => l.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                      : p.name || <span className="muted">—</span>}</td>
                    <td><code title={p.id}>{p.id.slice(0, 8)}…</code>{p.id === view.you.id && <span className="muted"> (you)</span>}</td>
                    <td>{editable
                      ? <select aria-label={`Role for ${p.id}`} value={p.role}
                          onChange={(e) => setPeople((l) => l.map((x, j) => (j === i ? { ...x, role: e.target.value as Role } : x)))}>
                          <option value="admin">Admin</option><option value="approver">Approver</option><option value="reviewer">Reviewer</option>
                        </select>
                      : p.role}</td>
                    <td>{editable && <button className="link" onClick={() => setPeople((l) => l.filter((_, j) => j !== i))}>Remove</button>}</td>
                  </tr>
                ))}
                {!people.length && <tr><td colSpan={4} className="muted">Nobody is listed.</td></tr>}
              </tbody>
            </table>

            {editable && (
              <div className="add-person">
                <input aria-label="User id" placeholder="User id" value={add.id} list="seen-ids"
                  onChange={(e) => setAdd({ ...add, id: e.target.value })} />
                <datalist id="seen-ids">{seen.map((id) => <option key={id} value={id}>Seen deciding invoices</option>)}</datalist>
                <input aria-label="Name" placeholder="Name" value={add.name} maxLength={80} onChange={(e) => setAdd({ ...add, name: e.target.value })} />
                <select aria-label="Role" value={add.role} onChange={(e) => setAdd({ ...add, role: e.target.value as Role })}>
                  <option value="reviewer">Reviewer</option><option value="approver">Approver</option><option value="admin">Admin</option>
                </select>
                <button className="ghost" onClick={addPerson} disabled={!add.id.trim()}>Add</button>
              </div>
            )}
            <p className="muted small">
              Your user id is <code>{view.you.id || "unknown"}</code>{view.you.id && <> <button className="link" onClick={() => void navigator.clipboard?.writeText(view.you.id)}>copy</button></>}.
              Someone who is not listed can send theirs to an admin from this page.
            </p>
            <ul className="muted small">{(Object.keys(ROLE_TEXT) as Role[]).map((r) => <li key={r}>{ROLE_TEXT[r]}</li>)}</ul>
          </section>

          <section className="panel">
            <h2>Rules</h2>
            <label className="check-line">
              <input type="checkbox" checked={anyone} disabled={!editable} onChange={(e) => setAnyone(e.target.checked)} />
              <span>Anyone signed in to the app may correct and save invoices (otherwise only listed reviewers)</span>
            </label>
            <label className="field-line">
              <span>Two approvers, one of them an admin, above</span>
              <input type="number" min={1} max={1000} step={1} value={two} disabled={!editable}
                onChange={(e) => setTwo(Number(e.target.value))} style={{ width: 80 }} />
              <span>× the approval limit</span>
            </label>
            <h2>Approval limits</h2>
            <table className="limits"><tbody>
              {Object.entries(view.limits).map(([c, n]) => <tr key={c}><td>{c}</td><td>{n.toLocaleString()}</td></tr>)}
            </tbody></table>
            <p className="muted small">Set in the project settings (auto_approve_limit) and applied when an invoice is read; not changed here.</p>

            {editable && (
              <div className="save-line">
                <input aria-label="Why" placeholder="Why (kept in the history)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
                <button className="primary" onClick={() => void save()} disabled={saving || noAdmin || dropsSelf}>{saving ? "Saving…" : "Save new version"}</button>
                {noAdmin && <span className="muted small">Keep at least one admin.</span>}
                {dropsSelf && <span className="muted small">You cannot take away your own admin role.</span>}
              </div>
            )}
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
