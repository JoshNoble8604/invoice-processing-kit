import Help from "./Help";
import { useEffect, useState } from "react";
import { getJson, postJson } from "./api";
import type { CustomFieldDef, FieldSettings } from "@project/lib/review";
import { BUILTIN_GUIDES } from "@project/lib/field-guides";

// Fields: what admins change about the fields without code. Custom fields of their own (text, a
// number or a date, required or not), a name to show for a built-in field, a note telling the
// model where a field is printed, and hiding a built-in field the checks do not read. FIN-API
// keeps each save as a row it never edits; this page only edits a draft and sends it.

type Builtin = { name: string; stored: string; label: string; hideable: boolean; required: boolean };
type HistoryEntry = { version: number; saved_by: string; saved_at: string; note: string; reset: boolean; changes: string[] };
export type FieldsView = {
  ok: boolean; source: "none" | "table"; version: number; problem: string; settings: FieldSettings | null;
  saved_by: string; saved_at: string; history: HistoryEntry[]; builtins: Builtin[]; types: string[]; max_custom: number;
  you: { id: string; can_edit: boolean };
  softenable?: Array<{ code: string; description: string }>;
  limits_in_force?: Record<string, number>; config_limits?: Record<string, number>;
};

const TYPE_TEXT: Record<CustomFieldDef["type"], string> = { text: "Text", number: "Number", date: "Date" };

function when(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export async function loadFields(): Promise<{ view: FieldsView | null; message: string }> {
  try {
    const r = await getJson<{ ok: boolean; message: string; view: FieldsView | null }>("/fields");
    return { view: r.view, message: r.ok ? "" : r.message };
  } catch (e) {
    return { view: null, message: (e as Error).message };
  }
}

const blankCustom = (): CustomFieldDef => ({ key: "", label: "", type: "text", required: false, guide: "" });

export default function Fields({ onBack, onChanged }: { onBack: () => void; onChanged: (v: FieldsView) => void }) {
  const [view, setView] = useState<FieldsView | null>(null);
  const [error, setError] = useState("");
  const [custom, setCustom] = useState<CustomFieldDef[]>([]);
  const [builtin, setBuiltin] = useState<FieldSettings["fields"]>({});
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  function show(v: FieldsView) {
    setView(v);
    setCustom((v.settings?.custom ?? []).map((c) => ({ ...c })));
    setBuiltin(JSON.parse(JSON.stringify(v.settings?.fields ?? {})));
    onChanged(v);
  }
  async function refresh() {
    const r = await loadFields();
    if (r.view) show(r.view);
    setError(r.message);
  }
  useEffect(() => { void refresh(); }, []);

  const editable = !!view?.you.can_edit;
  const setB = (name: string, patch: { label?: string; hidden?: boolean; guide?: string }) =>
    setBuiltin((b) => ({ ...b, [name]: { ...(b[name] ?? {}), ...patch } }));
  const setC = (i: number, patch: Partial<CustomFieldDef>) => setCustom((l) => l.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const unnamed = custom.some((c) => !c.label.trim());
  const full = custom.length >= (view?.max_custom ?? 12);

  async function save() {
    if (!view) return;
    setSaving(true);
    setResult(null);
    // Only what differs from the built-in field is sent; the server drops the rest anyway.
    const fields: FieldSettings["fields"] = {};
    Object.entries(builtin).forEach(([name, o]) => {
      const e: { label?: string; hidden?: boolean; guide?: string } = {};
      if (o.label?.trim()) e.label = o.label.trim();
      if (o.guide?.trim()) e.guide = o.guide.trim();
      if (o.hidden) e.hidden = true;
      if (Object.keys(e).length) fields[name] = e;
    });
    // The Rules page's settings live in the same document: send them back unchanged.
    const settings = { fields, custom: custom.map((c) => ({ ...c, label: c.label.trim(), guide: c.guide.trim() })), ...(view.settings?.rules ? { rules: view.settings.rules } : {}) };
    try {
      const r = await postJson<{ ok: boolean; message: string; view: FieldsView | null }>("/fields", { settings, expect_version: view.version, note });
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
    <main className="metrics policy fields-page">
      <div className="metrics-head">
        <h1>Fields <Help title="Fields">
          <p>The values read from every invoice.</p>
          <ul>
            <li><strong>Built-in fields</strong> (vendor, number, dates, totals, bank details and the rest) can be renamed, given guidance for the read, or hidden. They cannot be removed: the checks depend on them.</li>
            <li><strong>Your fields</strong> are read as well, with the guidance you write (what the field is and where it usually appears). A required field that cannot be read holds the invoice for review.</li>
          </ul>
          <p>Changes apply to invoices read after you save. Each save is a version; History lists them, and who saved each.</p>
        </Help></h1>
        {view && (
          <p className="muted small">
            {view.source === "none" ? "No changes saved yet: every field is as built."
              : `Version ${view.version}${view.saved_by ? `, saved by ${view.saved_by === view.you.id ? "you" : view.saved_by}` : ""}${view.saved_at ? ` on ${when(view.saved_at)}` : ""}.`}
            {" "}{editable ? "You can change them." : "Only a rules editor or an admin can change them."}
            {" "}Changes apply to invoices read after you save.
          </p>
        )}
      </div>

      {error && <div className="banner error" role="alert">{error}</div>}
      {view && !view.ok && (
        <div className="banner error" role="alert">
          <strong>Every new invoice is held for review.</strong> The field settings failed their check: {view.problem}{" "}
          {editable ? "Review them below and save to restart them." : "A rules editor or an admin must save them again."}
        </div>
      )}
      {result && <div className={`banner ${result.ok ? "ok" : "error"}`} role="status">{result.text}</div>}

      {view && (
        <div className="metrics-grid">
          <section className="panel wide">
            <h2>Your fields</h2>
            <p className="muted small">
              Fields the AI reads from every invoice as well as the built-in ones, shown under “Your fields” on each invoice.
              A required field that is not found, or not clearly read, holds the invoice for review.
            </p>
            <table className="people custom-fields">
              <thead><tr><th>Name</th><th>Type</th><th>Required</th><th>Where to find it (for the AI)</th><th /></tr></thead>
              <tbody>
                {custom.map((c, i) => (
                  <tr key={c.key || `new-${i}`}>
                    <td>{editable
                      ? <input aria-label={`Name of field ${i + 1}`} value={c.label} maxLength={40} placeholder="e.g. Cost centre"
                          onChange={(e) => setC(i, { label: e.target.value })} />
                      : c.label}
                      {c.key && <div className="muted small"><code>{c.key}</code></div>}</td>
                    <td>{editable
                      ? <select aria-label={`Type of ${c.label || `field ${i + 1}`}`} value={c.type}
                          onChange={(e) => setC(i, { type: e.target.value as CustomFieldDef["type"] })}>
                          {(Object.keys(TYPE_TEXT) as CustomFieldDef["type"][]).map((t) => <option key={t} value={t}>{TYPE_TEXT[t]}</option>)}
                        </select>
                      : TYPE_TEXT[c.type]}</td>
                    <td><input type="checkbox" aria-label={`${c.label || `Field ${i + 1}`} is required`} checked={c.required} disabled={!editable}
                      onChange={(e) => setC(i, { required: e.target.checked })} /></td>
                    <td>{editable
                      ? <input className="wide-input" aria-label={`Where to find ${c.label || `field ${i + 1}`}`} value={c.guide} maxLength={200}
                          placeholder="e.g. Printed as “Cost Ctr” under the PO number" onChange={(e) => setC(i, { guide: e.target.value })} />
                      : c.guide || <span className="muted">—</span>}</td>
                    <td className="row-action">{editable && <button className="ghost small" onClick={() => setCustom((l) => l.filter((_, j) => j !== i))}>Remove</button>}</td>
                  </tr>
                ))}
                {!custom.length && <tr><td colSpan={5} className="muted">No fields of your own yet.</td></tr>}
              </tbody>
            </table>
            {editable && (
              <div className="add-person">
                <button className="ghost" onClick={() => setCustom((l) => [...l, blankCustom()])} disabled={full}>Add a field</button>
                {full && <span className="muted small">At most {view.max_custom} fields of your own.</span>}
              </div>
            )}
            <p className="muted small">A field keeps its stored name once saved, so renaming it later keeps the values already read.
              Removing one stops it being read; invoices already read keep their value.</p>
          </section>

          <section className="panel wide">
            <h2>Built-in fields</h2>
            <p className="muted small">
              Give a field the name your team uses, or add to what the AI is already told (shown in grey) about where your vendors print it. Only fields the checks do not read can be hidden.
            </p>
            <table className="people builtins">
              <thead><tr><th>Field</th><th>Show as</th><th>Where to find it (for the AI)</th><th>Hide</th></tr></thead>
              <tbody>
                {view.builtins.map((b) => {
                  const o = builtin[b.name] ?? {};
                  return (
                    <tr key={b.name}>
                      <td>{b.label}{b.required && <span className="muted small"> · required</span>}</td>
                      <td>{editable
                        ? <input aria-label={`Show ${b.label} as`} value={o.label ?? ""} maxLength={40} placeholder={b.label}
                            onChange={(e) => setB(b.name, { label: e.target.value })} />
                        : o.label || <span className="muted">—</span>}</td>
                      <td>{editable
                        ? <input className="wide-input" aria-label={`Where to find ${b.label}`} value={o.guide ?? ""} maxLength={200}
                            placeholder="Add your own guidance" onChange={(e) => setB(b.name, { guide: e.target.value })} />
                        : o.guide && <div>{o.guide}</div>}
                        {BUILTIN_GUIDES[b.name] && <div className="muted small built-in-guide">Built in: {BUILTIN_GUIDES[b.name]}</div>}</td>
                      <td title={b.hideable ? "" : "The checks read this field, so it cannot be hidden"}>
                        <input type="checkbox" aria-label={`Hide ${b.label}`} checked={!!o.hidden} disabled={!editable || !b.hideable}
                          onChange={(e) => setB(b.name, { hidden: e.target.checked })} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {editable && (
              <div className="save-line">
                <input aria-label="Why" placeholder="Why (kept in the history)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
                <button className="primary" onClick={() => void save()} disabled={saving || unnamed}>{saving ? "Saving…" : "Save new version"}</button>
                {unnamed && <span className="muted small">Give every field of your own a name.</span>}
              </div>
            )}
          </section>

          <section className="panel wide">
            <h2>History</h2>
            {view.history.length ? (
              <ul className="reasons history">
                {view.history.map((h) => (
                  <li key={`${h.version}-${h.saved_at}`}>
                    <span><strong>Version {h.version}</strong>{h.reset ? " (restarted)" : ""}: {h.changes.length ? h.changes.join("; ") : "no change"}
                      {h.note && <span className="muted"> · {h.note}</span>}</span>
                    <span className="muted small">{h.saved_by === view.you.id ? "you" : h.saved_by} · {when(h.saved_at)}</span>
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
