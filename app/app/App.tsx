import { useCallback, useEffect, useMemo, useState } from "react";
import { getJson, postJson, SignInError } from "./api";
import Detail from "./Detail";
import Metrics from "./Metrics";
import Policy, { loadPolicy, type PolicyView } from "./Policy";
import Fields, { loadFields, type FieldsView } from "./Fields";
import Assistant from "./Assistant";
import type { Alert } from "@project/lib/alerts";
import { latestChecks, type Check } from "@project/lib/checks";
import {
  applyFieldSettings, bucketOf, confidenceLine, heldForConfidence, isWithdrawn, money, openByCurrency, stats, whyLine,
  type Bucket, type InFlight, type Invoice,
} from "@project/lib/review";

// Accounts payable review. The queue leads with what needs a person and why; everything the
// pipeline settled on its own is one click away but quiet.

type ListResponse = { ok: boolean; message: string; generated_at: string; invoices: Invoice[]; in_flight: InFlight[] };

type Tab = Bucket | "all" | "low_confidence" | "to_check";
const TABS: Array<{ key: Tab; label: string }> = [
  { key: "needs_review", label: "Needs review" },
  // Read cleanly and held only for the amount: a spend to approve, nothing to check.
  { key: "needs_approval", label: "Needs approval" },
  // Within Needs review: the ones held because the read itself is in doubt.
  { key: "low_confidence", label: "Low confidence" },
  { key: "approved", label: "Approved" },
  { key: "filed", label: "Filed receipts" },
  { key: "rejected", label: "Rejected" },
  { key: "all", label: "Everything" },
  // Not a queue of work the pipeline needs: every invoice nobody has checked the read of yet.
  { key: "to_check", label: "To check" },
];

function when(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "—" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export default function App() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? "light");
  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("finance_theme", next); } catch { /* storage blocked */ }
    setTheme(next);
  }
  const [data, setData] = useState<ListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<Tab>("needs_review");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [page, setPage] = useState<"queue" | "metrics" | "policy" | "fields">("queue");
  const showMetrics = page === "metrics", showPolicy = page === "policy", showFields = page === "fields";
  const toggle = (p: "metrics" | "policy" | "fields") => { setOpenId(null); setPage((x) => (x === p ? "queue" : p)); };
  const [policy, setPolicy] = useState<PolicyView | null>(null);
  useEffect(() => { void loadPolicy().then((r) => setPolicy(r.view)); }, []);
  // The field settings rename, hide and add fields on every invoice, so they are read first.
  const [fieldsView, setFieldsView] = useState<FieldsView | null>(null);
  const onFields = (v: FieldsView | null) => { applyFieldSettings(v?.ok ? v.settings : null); setFieldsView(v); };
  useEffect(() => { void loadFields().then((r) => onFields(r.view)); }, []);
  const [sweep, setSweep] = useState<string | null>(null);
  // Standing alerts (failed or stalled files, long waits, an inbox nobody sweeps). The policy and
  // field-settings ones have their own banners below, so they are not repeated here.
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const loadAlerts = useCallback(async () => {
    try {
      const r = await getJson<{ alerts: Alert[] }>("/alerts");
      setAlerts((r.alerts ?? []).filter((a) => !/^(policy|fields):broken/.test(a.id)));
    } catch { /* the queue's own error banner covers an unreachable service */ }
  }, []);
  useEffect(() => { void loadAlerts(); }, [loadAlerts]);
  const [checks, setChecks] = useState<Map<string, Check>>(new Map());
  const [checkError, setCheckError] = useState<string | null>(null);

  const loadChecks = useCallback(async () => {
    try {
      const r = await getJson<{ ok: boolean; message: string; rows: any[] }>("/checks");
      if (r.ok) { setChecks(latestChecks(r.rows)); setCheckError(null); } else setCheckError(r.message || "Checks could not be loaded.");
    } catch (e) {
      setCheckError(`Checks could not be loaded: ${(e as Error).message}`);
    }
  }, []);
  useEffect(() => { void loadChecks(); }, [loadChecks]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await getJson<ListResponse>("/invoices");
      setData(r);
      setError(r.ok ? null : r.message || "The invoice service did not answer.");
    } catch (e) {
      setError(e instanceof SignInError ? e.message : `Could not load invoices: ${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const invoices = useMemo(() => (data?.invoices ?? []).filter((i) => !isWithdrawn(i)), [data]);
  const s = useMemo(() => stats(invoices), [invoices]);
  const open = useMemo(() => openByCurrency(invoices), [invoices]);
  const lowCount = useMemo(() => invoices.filter(heldForConfidence).length, [invoices]);
  const checkedCount = useMemo(() => invoices.filter((i) => checks.has(i.drive_item_id)).length, [invoices, checks]);
  const rows = useMemo(() => invoices.filter((i) => {
    if (tab === "low_confidence") { if (!heldForConfidence(i)) return false; }
    else if (tab === "to_check") { if (checks.has(i.drive_item_id)) return false; }
    else if (tab !== "all" && bucketOf(i) !== tab) return false;
    if (!q) return true;
    const hay = [i.file_name, i.summary?.vendor_name, i.summary?.invoice_number].filter(Boolean).join(" ").toLowerCase();
    return hay.includes(q.toLowerCase());
  }), [invoices, tab, q, checks]);

  const current = openId ? invoices.find((i) => i.drive_item_id === openId) ?? null : null;

  async function runSweep() {
    setSweep("Checking the inbox…");
    try {
      const r = await postJson<{ ok: boolean; dispatched: number; message: string }>("/sweep", {});
      setSweep(r.ok ? (r.dispatched ? `Picked up ${r.dispatched} new file${r.dispatched === 1 ? "" : "s"}. Results appear in about a minute.` : "Nothing new in the inbox.") : r.message);
    } catch (e) {
      setSweep((e as Error).message);
    }
  }

  return (
    <div className="shell">
      <header className="top">
        <div className="brand">
          <span className="mark">AP</span>
          <div>
            <strong>Invoice review</strong>
            <small>Finance · Accounts Payable</small>
          </div>
        </div>
        <div className="top-actions">
          {data?.generated_at && <span className="muted">as of {when(data.generated_at)}</span>}
          <button className={showMetrics ? "primary" : "ghost"} onClick={() => toggle("metrics")}>{showMetrics ? "Queue" : "Metrics"}</button>
          <button className={showFields ? "primary" : "ghost"} onClick={() => toggle("fields")}>{showFields ? "Queue" : "Fields"}</button>
          <button className={showPolicy ? "primary" : "ghost"} onClick={() => toggle("policy")}>{showPolicy ? "Queue" : "Approval policy"}</button>
          <button className="ghost" onClick={() => void runSweep()}>Check inbox now</button>
          <button className="ghost" onClick={() => { void load(); void loadChecks(); void loadAlerts(); }} disabled={loading}>{loading ? "Loading…" : "Refresh"}</button>
          <button className="ghost theme-toggle" onClick={toggleTheme}>{theme === "dark" ? "Light mode" : "Dark mode"}</button>
        </div>
      </header>

      {sweep && <div className="banner info" role="status">{sweep}</div>}
      {error && <div className="banner error" role="alert">{error}</div>}
      {checkError && <div className="banner error" role="alert">{checkError}</div>}
      {alerts.length > 0 && (
        <div className={`banner ${alerts.some((a) => a.level === "error") ? "error" : "warn"}`} role="alert">
          <strong>Needs attention</strong>
          <ul className="alerts">{alerts.map((a) => <li key={a.id}>{a.text}</li>)}</ul>
        </div>
      )}
      {policy && !policy.ok && !showPolicy && (
        <div className="banner error" role="alert">
          Approvals are stopped: the approval policy failed its check ({policy.problem}){" "}
          <button className="link" onClick={() => { setOpenId(null); setPage("policy"); }}>Open the approval policy</button>
        </div>
      )}
      {fieldsView && !fieldsView.ok && !showFields && (
        <div className="banner error" role="alert">
          Every new invoice is held for review: the field settings failed their check ({fieldsView.problem}){" "}
          <button className="link" onClick={() => { setOpenId(null); setPage("fields"); }}>Open the fields</button>
        </div>
      )}

      {showPolicy ? (
        <Policy invoices={invoices} onBack={() => setPage("queue")} onChanged={setPolicy} />
      ) : showFields ? (
        <Fields onBack={() => setPage("queue")} onChanged={onFields} />
      ) : showMetrics ? (
        <Metrics invoices={invoices} checks={checks} onBack={() => setPage("queue")} />
      ) : current ? (
        <Detail
          invoice={current}
          onBack={() => setOpenId(null)}
          onDecided={async () => { await load(); }}
          all={invoices}
          onOpen={(id) => setOpenId(id)}
          check={checks.get(current.drive_item_id) ?? null}
          allChecks={checks}
          onChecked={async () => {
            await loadChecks();
            // Working through the To check tab: straight on to the next invoice nobody has checked.
            if (tab === "to_check") {
              const next = rows.find((i) => i.drive_item_id !== current.drive_item_id && !checks.has(i.drive_item_id));
              setOpenId(next ? next.drive_item_id : null);
            }
          }}
          toCheck={tab === "to_check" ? rows.filter((i) => !checks.has(i.drive_item_id)).length : null}
        />
      ) : (
        <main>
          <section className="tiles" aria-label="Summary">
            <Tile value={s.needs_review} label="Need checking" tone={s.needs_review ? "amber" : undefined} onClick={() => setTab("needs_review")} />
            <Tile value={s.needs_approval} label="Need approval only" onClick={() => setTab("needs_approval")} />
            <Tile value={s.held_money} label="Held: duplicate, paid or bank change" tone={s.held_money ? "red" : undefined} onClick={() => setTab("needs_review")} />
            <Tile value={s.touchless_pct === null ? "—" : `${s.touchless_pct}%`} label="Handled without a person" />
            <Tile value={s.total} label="Documents on file" onClick={() => setTab("all")} />
            <Tile value={`${checkedCount} of ${s.total}`} label="Reads checked by a person" onClick={() => setTab("to_check")} />
          </section>

          {open.length > 0 && (
            <p className="open-line">
              <span className="muted">Open to pay:</span>{" "}
              {open.map((o, i) => (
                <span key={o.currency}>{i > 0 && " · "}<strong>{money(o.total, o.currency === "—" ? null : o.currency)}</strong> <span className="muted">across {o.count}</span></span>
              ))}
              <span className="muted"> — currencies are never added together.</span>
            </p>
          )}

          {(data?.in_flight?.length ?? 0) > 0 && (
            <section className="inflight">
              <h3>In progress or failed</h3>
              <ul>
                {data!.in_flight.map((f) => (
                  <li key={f.drive_item_id}>
                    <span className={`pill ${f.status === "failed" ? "red" : ""}`}>{f.status}</span> {f.file_name}
                    {f.note && <span className="muted"> — {f.note}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="toolbar">
            <nav className="tabs" aria-label="Queue">
              {TABS.map((t) => {
                const n = t.key === "all" ? s.total : t.key === "low_confidence" ? lowCount : t.key === "to_check" ? s.total - checkedCount : s[t.key];
                return (
                  <button key={t.key} className={tab === t.key ? "active" : ""} onClick={() => setTab(t.key)}>
                    {t.label} <span className="count">{n}</span>
                  </button>
                );
              })}
            </nav>
            <input className="search" placeholder="Search vendor, invoice number or file" aria-label="Search"
              value={q} onChange={(e) => setQ(e.target.value)} />
          </div>

          {rows.length === 0 ? (
            <div className="empty">{loading ? "Loading invoices…" : tab === "needs_review" ? "Nothing is waiting for a person."
              : tab === "needs_approval" ? "Nothing is waiting for approval."
              : tab === "low_confidence" ? "Nothing is held for a doubtful read."
              : tab === "to_check" ? "Every read has been checked by a person." : "No invoices here."}</div>
          ) : (
            <div className="table-wrap">
              <table className="queue">
                <thead>
                  <tr><th>Vendor</th><th>Invoice</th><th className="num">Amount</th><th>Why</th><th>Received</th></tr>
                </thead>
                <tbody>
                  {rows.map((i) => {
                    const why = tab === "low_confidence" ? confidenceLine(i) : whyLine(i);
                    return (
                      <tr key={i.drive_item_id} onClick={() => setOpenId(i.drive_item_id)} tabIndex={0}
                        onKeyDown={(e) => { if (e.key === "Enter") setOpenId(i.drive_item_id); }}>
                        <td>
                          <strong>{i.summary?.vendor_name ?? "—"}</strong>
                          <small className="file">{i.file_name}</small>
                        </td>
                        <td>
                          {i.summary?.invoice_number ?? "—"}
                          {i.summary?.document_kind && i.summary.document_kind !== "invoice" && (
                            <small className="file">{String(i.summary.document_kind).replace(/_/g, " ")}</small>
                          )}
                        </td>
                        <td className="num">{money(i.summary?.total, i.summary?.currency)}</td>
                        <td><span className={`why ${why.tone}`}>{why.text}</span></td>
                        <td className="muted">{when(i.processed_at)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </main>
      )}
      <Assistant invoices={invoices} onChanged={() => { void load(); }} />
    </div>
  );
}

function Tile({ value, label, tone, onClick }: { value: number | string; label: string; tone?: "amber" | "red"; onClick?: () => void }) {
  const body = (<><span className={`tile-value ${tone ?? ""}`}>{value}</span><span className="tile-label">{label}</span></>);
  return onClick
    ? <button className="tile" onClick={onClick}>{body}</button>
    : <div className="tile">{body}</div>;
}
