import Help from "./Help";
import { useEffect, useState } from "react";
import { postJson } from "./api";
import { loadFields, type FieldsView } from "./Fields";
import type { RulesSettings } from "@project/lib/review";

// Rules: what a rules editor or an admin changes about the checks without code. The approval
// limit per currency, the names of our own company (an invoice addressed to anyone else is
// held), and which findings only warn. Kept in the same versioned document as the fields, so
// FIN-API checks, versions and audits it the same way; this page only edits a draft and sends it.
// Findings that protect payments (bank details, duplicates, totals, PO and vendor checks) are
// never offered: FIN-API refuses them (RULE_SOFTENABLE in lib/validation.js).

type Row = { cur: string; amount: string };

export default function Rules({ onBack, onChanged }: { onBack: () => void; onChanged: (v: FieldsView) => void }) {
  const [view, setView] = useState<FieldsView | null>(null);
  const [error, setError] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [names, setNames] = useState("");
  const [warn, setWarn] = useState<string[]>([]);
  const [ns, setNs] = useState<"hold" | "warn" | "off">("hold");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  function show(v: FieldsView) {
    setView(v);
    const r = v.settings?.rules ?? {};
    setRows(Object.entries(r.limits ?? {}).map(([cur, n]) => ({ cur, amount: String(n) })));
    setNames((r.own_company_names ?? []).join("\n"));
    setWarn([...(r.warn_only ?? [])]);
    setNs(r.netsuite ?? "hold");
    onChanged(v);
  }
  async function refresh() {
    const r = await loadFields();
    if (r.view) show(r.view);
    setError(r.message);
  }
  useEffect(() => { void refresh(); }, []);

  const editable = !!view?.you.can_edit;
  const setRow = (i: number, patch: Partial<Row>) => setRows((l) => l.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const badRow = rows.some((x) => !/^[A-Za-z]{3}$/.test(x.cur.trim()) || x.amount.trim() === "" || !(Number(x.amount) >= 0));

  async function save() {
    if (!view?.settings && view?.source !== "none") return;
    if (!view) return;
    setSaving(true);
    setResult(null);
    const limits: Record<string, number> = {};
    rows.forEach((x) => { limits[x.cur.trim().toUpperCase()] = Number(x.amount); });
    const own = names.split("\n").map((s) => s.trim()).filter(Boolean);
    const rules: RulesSettings = {};
    if (Object.keys(limits).length) rules.limits = limits;
    if (own.length) rules.own_company_names = own;
    if (warn.length) rules.warn_only = warn;
    if (ns !== "hold") rules.netsuite = ns;
    // The fields live in the same document: send them back unchanged.
    const settings = { fields: view.settings?.fields ?? {}, custom: view.settings?.custom ?? [], rules };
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

  const defaults = view?.config_limits ?? {};
  const inForce = view?.limits_in_force ?? {};

  return (
    <main className="metrics policy fields-page">
      <div className="metrics-head">
        <h1>Rules <Help title="Rules">
          <p>What every invoice is checked against, beyond the checks built in.</p>
          <ul>
            <li><strong>Approval limits</strong>: per currency. At or under its limit, with nothing holding it, an invoice is approved with no person. Above it, a manager or admin approves.</li>
            <li><strong>Our company names</strong>: the names an invoice may be addressed to. Billed to any other name, it is held: it may not be ours to pay.</li>
            <li><strong>Findings that only warn</strong>: ticked findings still show on the invoice but no longer hold it. Checks that protect money (bank details, duplicates, totals, purchase orders) always hold and are not listed.</li>
          </ul>
          <p>Changes apply to invoices read or approved after you save. Each save is a new version, listed with who made it on the Fields page.</p>
        </Help></h1>
        {view && (
          <p className="muted small">
            Saved with the fields as version {view.version}. {editable ? "You can change them." : "Only a rules editor or an admin can change them."}
            {" "}Changes apply to invoices read or approved after you save, and are kept in the Fields page history.
          </p>
        )}
      </div>

      {error && <div className="banner error" role="alert">{error}</div>}
      {view && !view.ok && (
        <div className="banner error" role="alert">
          <strong>Every new invoice is held for review.</strong> The field and rule settings failed their check: {view.problem}
        </div>
      )}
      {result && <div className={`banner ${result.ok ? "ok" : "error"}`} role="status">{result.text}</div>}

      {view && (
        <div className="metrics-grid">
          <section className="panel wide">
            <h2>Approval limits</h2>
            <p className="muted small">
              An invoice at or under its currency's limit, with nothing holding it, is approved without review; above it a manager
              or admin approves. A currency not listed here uses the default.
            </p>
            <table className="people">
              <thead><tr><th>Currency</th><th>Limit</th><th>Default</th><th /></tr></thead>
              <tbody>
                {rows.map((x, i) => (
                  <tr key={i}>
                    <td>{editable
                      ? <input aria-label={`Currency ${i + 1}`} value={x.cur} maxLength={3} style={{ width: 70 }} placeholder="GBP"
                          onChange={(e) => setRow(i, { cur: e.target.value.toUpperCase() })} />
                      : x.cur}</td>
                    <td>{editable
                      ? <input aria-label={`Limit for ${x.cur || "currency " + (i + 1)}`} type="number" min={0} step="0.01" value={x.amount}
                          style={{ width: 140 }} onChange={(e) => setRow(i, { amount: e.target.value })} />
                      : Number(x.amount).toLocaleString()}</td>
                    <td className="muted">{defaults[x.cur.trim().toUpperCase()] !== undefined ? defaults[x.cur.trim().toUpperCase()].toLocaleString() : "none"}</td>
                    <td className="row-action">{editable && <button className="ghost small" onClick={() => setRows((l) => l.filter((_, j) => j !== i))}>Remove</button>}</td>
                  </tr>
                ))}
                {!rows.length && <tr><td colSpan={4} className="muted">No limits of your own: the defaults apply.</td></tr>}
              </tbody>
            </table>
            {editable && rows.length < 20 && (
              <button className="ghost small" onClick={() => setRows((l) => [...l, { cur: "", amount: "" }])}>Add a currency</button>
            )}
            <p className="muted small">
              In force now: {Object.entries(inForce).map(([c, n]) => `${c} ${n.toLocaleString()}`).join(", ") || "none"}.
            </p>
          </section>

          <section className="panel wide">
            <h2>Our company names</h2>
            <p className="muted small">
              The names an invoice may be addressed to, one per line. An invoice billed to any other name is held for review.
              Leave empty to use the names already set up.
            </p>
            <textarea aria-label="Our company names" rows={4} value={names} disabled={!editable} maxLength={900}
              onChange={(e) => setNames(e.target.value)} style={{ width: "100%" }} />
          </section>

          <section className="panel wide">
            <h2>Findings that only warn</h2>
            <p className="muted small">
              A ticked finding is still shown on the invoice but no longer holds it. Findings that protect payments, such as bank
              details, duplicates, totals and purchase orders, always hold and are not listed.
            </p>
            <ul className="role-list">
              {(view.softenable ?? []).map((s) => (
                <li key={s.code}>
                  <label className="field-line">
                    <input type="checkbox" disabled={!editable} checked={warn.includes(s.code)}
                      onChange={(e) => setWarn((w) => (e.target.checked ? [...w, s.code].sort() : w.filter((c) => c !== s.code)))} />
                    <span>{s.description}</span>
                  </label>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel wide">
            <h2>NetSuite checks</h2>
            <p className="muted small">
              Before review, each invoice is checked against NetSuite: the vendor is set up and active, and the purchase order it
              names exists, is open, is with the same vendor and currency, and has enough left to bill.
            </p>
            <select aria-label="NetSuite checks" value={ns} disabled={!editable} onChange={(e) => setNs(e.target.value as "hold" | "warn" | "off")}>
              <option value="hold">Hold the invoice (recommended)</option>
              <option value="warn">Warn only: show the finding, hold nothing</option>
              <option value="off">Off: do not check NetSuite</option>
            </select>
            {ns !== "hold" && <p className="muted small">Applies to invoices read after you save.</p>}
          </section>

          {editable && (
            <section className="panel wide">
              <div className="save-line">
                <input aria-label="Why" placeholder="Why (kept in the history)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
                <button className="primary" onClick={() => void save()} disabled={saving || badRow}>{saving ? "Saving…" : "Save new version"}</button>
                {badRow && <span className="muted small">Each limit needs a three-letter currency and an amount of 0 or more.</span>}
              </div>
            </section>
          )}
        </div>
      )}
    </main>
  );
}
