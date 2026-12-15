import Help from "./Help";
import { useEffect, useMemo, useState } from "react";
import { getJson } from "./api";
import type { Feedback } from "@project/lib/feedback";
import { inWindow, metrics, type Window } from "@project/lib/metrics";
import { label, type Invoice } from "@project/lib/review";
import { scoreChecks, type Check } from "@project/lib/checks";
import { countByReason, reasonOf, rejectionOf, rejectionsCsv } from "@project/lib/rejections";

const TITLES: Record<string, string> = {
  OVER_APPROVAL_LIMIT: "Over the approval limit", NO_APPROVAL_LIMIT: "No approval limit for the currency",
  SEVERAL_DOCUMENTS: "Several documents in one PDF", DUPLICATE_INVOICE: "Duplicate", ALREADY_PAID: "Already paid", PARTLY_PAID: "Partly paid", CREDIT_NOTE_ON_FILE: "Credit note on file",
  BANK_DETAILS_CHANGED: "Bank details changed", NEW_BANK_DETAILS: "First bank details", NEW_VENDOR: "New vendor", NOT_A_BILL: "Not a bill",
  DOES_NOT_ADD_UP: "Does not add up", SUSPECTED_MISREAD: "Suspected misread", NOT_ON_PAGE: "Not found on the page",
  TAX_RATE_MISMATCH: "Tax rate mismatch", DUE_DATE_IMPLAUSIBLE: "Implausible due date", DUE_BEFORE_INVOICE: "Due before invoice date",
  VENDOR_IS_CUSTOMER: "Vendor read as the customer", BILLED_TO_OTHER_COMPANY: "Addressed to another company", POSSIBLE_DUPLICATE: "Possible duplicate", MISSING_REQUIRED: "Required field missing", BAD_DATE: "Unreadable date",
  UNKNOWN_CURRENCY: "Unknown currency", IBAN_CHECKSUM: "IBAN check failed", ROUTING_CHECKSUM: "Routing number check failed",
  VAT_CHECKSUM: "VAT number check failed", BAD_SORT_CODE: "Bad sort code",
};

const p = (n: number | null, digits = 0) => (n === null ? "—" : `${(n * 100).toFixed(digits)}%`);
const shortWeek = (w: string) => {
  const d = new Date(`${w}T00:00:00Z`);
  return isNaN(d.getTime()) ? w : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
};
const hours = (h: number | null) => (h === null ? "—" : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} days`);

/** A bar for a share, 0..1; empty when there is nothing to measure. */
function Bar({ value, tone }: { value: number | null; tone?: "ok" | "warn" }) {
  if (value === null) return <span className="muted">—</span>;
  return (
    <span className="bar" title={p(value, 1)}>
      <span className={`bar-fill ${tone ?? ""}`} style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} />
      <span className="bar-text">{p(value)}</span>
    </span>
  );
}

export default function Metrics({ invoices, checks = new Map(), onBack }: { invoices: Invoice[]; checks?: Map<string, Check>; onBack: () => void }) {
  const [win, setWin] = useState<Window>("90");
  const m = useMemo(() => metrics(inWindow(invoices, win)), [invoices, win]);
  const sc = useMemo(() => scoreChecks(inWindow(invoices, win), checks), [invoices, win, checks]);
  const wrongBy = useMemo(() => {
    const by = new Map<string, number>();
    sc.wrong.forEach((w) => by.set(w.field, (by.get(w.field) ?? 0) + 1));
    return [...by.entries()].sort((a, b) => b[1] - a[1]);
  }, [sc]);
  const maxReason = m.reasons[0]?.count ?? 1;
  const cal = m.calibration;

  return (
    <main className="metrics">
      <div className="metrics-head">
        <h1>How the pipeline is doing <Help title="Metrics">
          <p>How much went through with no person, why the rest was held, and how accurate the reading is.</p>
          <p>Accuracy comes from <strong>reads checked by a person</strong>: someone compared what was read with the page. The more invoices are checked (the To check view), the more these figures can be trusted.</p>
          <p>"Does low confidence predict a mistake?" compares the read's own doubt with what people actually corrected: if they match, holding doubtful reads is catching the right ones.</p>
        </Help></h1>
        <nav className="tabs" aria-label="Period">
          {([["30", "Last 30 days"], ["90", "Last 90 days"], ["all", "Everything"]] as Array<[Window, string]>).map(([k, l]) => (
            <button key={k} className={win === k ? "active" : ""} onClick={() => setWin(k)}>{l}</button>
          ))}
        </nav>
        <p className="muted small">By the day each document was read. {m.docs} document{m.docs === 1 ? "" : "s"} in this period.</p>
      </div>

      <section className="tiles" aria-label="Headline">
        <div className="tile"><span className="tile-value">{p(m.stp)}</span>
          <span className="tile-label">Straight through: {m.straight} of {m.docs} approved with no person</span></div>
        <div className="tile"><span className="tile-value">{p(m.accuracy, 1)}</span>
          <span className="tile-label">Fields right as read, on the {m.reviewed} invoice{m.reviewed === 1 ? "" : "s"} a person reviewed</span></div>
        <div className="tile"><span className="tile-value">{p(m.correctedRate, 1)}</span>
          <span className="tile-label">Fields corrected: {m.corrected} of {m.fieldsReviewed}; {m.docsCorrected} invoice{m.docsCorrected === 1 ? "" : "s"} had one or more</span></div>
        <div className="tile"><span className="tile-value">{hours(m.medianHoursToDecision)}</span>
          <span className="tile-label">Median from reading to a person's decision · {m.waiting} waiting now</span></div>
      </section>

      <section className="panel">
        <h2>Reads checked by a person</h2>
        <p className="muted small">The only accuracy that covers invoices approved with no person: someone compared every field
          with the page (the To check tab). {sc.invoices} of {m.docs} checked so far.</p>
        <section className="tiles" aria-label="Checked reads">
          <div className="tile"><span className="tile-value">{p(sc.fields ? sc.right / sc.fields : null, 1)}</span>
            <span className="tile-label">Fields read right: {sc.right} of {sc.fields}, on {sc.invoices} checked invoice{sc.invoices === 1 ? "" : "s"}</span></div>
          <div className="tile"><span className="tile-value">{p(sc.autoFields ? sc.autoRight / sc.autoFields : null, 1)}</span>
            <span className="tile-label">On straight-through invoices: {sc.autoRight} of {sc.autoFields} fields, {sc.autoInvoices} invoice{sc.autoInvoices === 1 ? "" : "s"}</span></div>
          <div className="tile"><span className="tile-value">{sc.linesWrong}</span>
            <span className="tile-label">Checked invoices whose line items were wrong</span></div>
        </section>
        {wrongBy.length > 0 && (
          <table className="queue"><thead><tr><th>Field read wrong</th><th className="num">Invoices</th></tr></thead>
            <tbody>{wrongBy.map(([k, n]) => <tr key={k}><td>{label(k)}</td><td className="num">{n}</td></tr>)}</tbody></table>
        )}
      </section>

      {m.reviewed < 20 && (
        <p className="next-step">Accuracy and corrections are measured only where a person checked the invoice, so they are
          worth little until more are reviewed ({m.reviewed} so far). Straight-through rate and read confidence cover every document.</p>
      )}

      <section className="panel">
        <h2>Week by week</h2>
        <div className="table-wrap">
          <table className="queue">
            <thead><tr><th>Week of</th><th className="num">Documents</th><th>Straight through</th><th>Mean read confidence</th>
              <th className="num">Reviewed</th><th>Fields right as read</th><th className="num">Learned fixes</th></tr></thead>
            <tbody>
              {m.weeks.map((w) => (
                <tr key={w.week}>
                  <td>{shortWeek(w.week)}</td>
                  <td className="num">{w.docs}</td>
                  <td><Bar value={w.stp} tone="ok" /></td>
                  <td><Bar value={w.meanConfidence} /></td>
                  <td className="num">{w.reviewed}</td>
                  <td>{w.fields ? <Bar value={w.accuracy} tone="ok" /> : <span className="muted">none reviewed</span>}</td>
                  <td className="num">{w.learned || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">Learned fixes: when reviewers have made the same correction on three or more invoices from a vendor,
          the pipeline makes it itself on the next one, before review (party names, addresses, terms and line-item rows; never bank
          details or amounts). {m.learned
            ? `${m.learned} applied on ${m.learnedInvoices} invoice${m.learnedInvoices === 1 ? "" : "s"}; people changed ${m.learnedUndone} of them afterwards.`
            : "None applied yet."} If the learning works, fields right as read should rise for vendors once they have three reviewed invoices.</p>
      </section>

      <RejectionsPanel invoices={invoices} />

      <div className="metrics-grid">
        <section className="panel">
          <h2>Why documents were held</h2>
          <p className="muted small">{m.held} held for a person; a document can be held for more than one reason.</p>
          <ul className="reasons">
            {m.reasons.map((r) => (
              <li key={r.code}>
                <span>{TITLES[r.code] ?? r.code}</span>
                <span className="bar"><span className="bar-fill warn" style={{ width: `${(r.count / maxReason) * 100}%` }} /><span className="bar-text">{r.count}</span></span>
              </li>
            ))}
            {!m.reasons.length && <li className="muted">Nothing was held.</li>}
          </ul>
        </section>

        <section className="panel">
          <h2>Does low confidence predict a mistake?</h2>
          <p className="muted small">On reviewed invoices, how often a field was corrected, by the confidence it was read at.</p>
          <table className="queue">
            <thead><tr><th>Read at</th><th className="num">Fields</th><th className="num">Corrected</th><th>Rate</th></tr></thead>
            <tbody>
              <tr><td>85% or more</td><td className="num">{cal.high.read}</td><td className="num">{cal.high.corrected}</td>
                <td><Bar value={cal.high.read ? cal.high.corrected / cal.high.read : null} tone="warn" /></td></tr>
              <tr><td>Below 85%</td><td className="num">{cal.low.read}</td><td className="num">{cal.low.corrected}</td>
                <td><Bar value={cal.low.read ? cal.low.corrected / cal.low.read : null} tone="warn" /></td></tr>
            </tbody>
          </table>
          <p className="muted small">If fields read at 85% or more are corrected as often as the rest, the confidence floor is not
            doing its job. Corrections made before 21 Oct 2026 did not keep the confidence and are left out.</p>
          {m.linesCorrected > 0 && <p className="small">Line items corrected on {m.linesCorrected} reviewed invoice{m.linesCorrected === 1 ? "" : "s"}.</p>}
        </section>
      </div>

      <section className="panel">
        <h2>Fields people corrected</h2>
        {m.fields.some((f) => f.corrected) ? (
          <div className="table-wrap">
            <table className="queue">
              <thead><tr><th>Field</th><th className="num">On reviewed invoices</th><th className="num">Corrected</th><th className="num">Confirmed</th><th>Correction rate</th></tr></thead>
              <tbody>
                {m.fields.filter((f) => f.corrected || f.confirmed).map((f) => (
                  <tr key={f.field}><td>{f.label}</td><td className="num">{f.read}</td><td className="num">{f.corrected}</td>
                    <td className="num">{f.confirmed}</td><td><Bar value={f.rate} tone="warn" /></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">No field has been corrected yet.</p>}
      </section>

      <section className="panel">
        <h2>By vendor</h2>
        <div className="table-wrap">
          <table className="queue">
            <thead><tr><th>Vendor</th><th className="num">Documents</th><th>Straight through</th><th className="num">Fields corrected</th></tr></thead>
            <tbody>
              {m.vendors.map((v) => (
                <tr key={v.vendor}><td>{v.vendor}</td><td className="num">{v.docs}</td><td><Bar value={v.stp} tone="ok" /></td>
                  <td className="num">{v.corrected || ""}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <FeedbackPanel />
    </main>
  );
}

const AREA_NAMES: Record<string, string> = { queue: "The queue", invoice: "An invoice screen", checks: "Checks and holds",
  metrics: "Metrics", assistant: "Ask Tray", other: "Something else" };

/** What reviewers have asked the app to do, from the form and from Ask Tray, newest first. */
function FeedbackPanel() {
  const [state, setState] = useState<{ items?: Feedback[]; error?: string }>({});
  useEffect(() => {
    getJson<{ ok: boolean; message: string; feedback: Feedback[] }>("/feedback?months=6")
      .then((r) => setState(r.ok ? { items: r.feedback } : { error: r.message || "Feedback could not be loaded." }))
      .catch((e) => setState({ error: (e as Error).message }));
  }, []);
  return (
    <section className="panel">
      <h2>What reviewers asked for</h2>
      <p className="muted small">Suggestions sent from Ask Tray over the last six months, in their words.</p>
      {state.error ? <p className="muted">{state.error}</p>
        : !state.items ? <p className="muted">Loading…</p>
        : !state.items.length ? <p className="muted">No suggestions yet.</p>
        : (
          <ul className="feedback-list">
            {state.items.map((f) => (
              <li key={f.id}>{f.text}
                <span className="meta">{AREA_NAMES[f.area] ?? f.area} · {new Date(f.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}
                  · {f.via === "assistant" ? "taken down by Ask Tray" : "typed in"}{f.drive_item_id ? " · about an invoice" : ""}</span>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}

/** Every rejection: by reason, how many are still open, the notes on reads too wrong to correct, and a CSV of the lot. */
function RejectionsPanel({ invoices }: { invoices: Invoice[] }) {
  const counts = useMemo(() => countByReason(invoices), [invoices]);
  const bad = useMemo(() => invoices.filter((i) => reasonOf(rejectionOf(i)?.code).extraction && rejectionOf(i)?.code === "read_wrong")
    .sort((a, b) => rejectionOf(b)!.at.localeCompare(rejectionOf(a)!.at)), [invoices]);
  const total = counts.reduce((n, c) => n + c.n, 0), open = counts.reduce((n, c) => n + c.open, 0);
  const max = Math.max(1, ...counts.map((c) => c.n));
  function download() {
    const url = URL.createObjectURL(new Blob([rejectionsCsv(invoices)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = `rejections-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <section className="panel">
      <h2>Rejections</h2>
      <p className="muted small">{total} rejected with a reason, {open} still open. Notes on reads too wrong to correct are the feedback for improving the read.
        {" "}<button className="link small" disabled={!total} onClick={download}>Download CSV</button></p>
      <ul className="reasons">
        {counts.map((c) => (
          <li key={c.code}>
            <span>{c.label}{c.open ? <small className="muted"> · {c.open} open</small> : null}</span>
            <span className="bar"><span className="bar-fill warn" style={{ width: `${(c.n / max) * 100}%` }} /><span className="bar-text">{c.n}</span></span>
          </li>
        ))}
        {!counts.length && <li className="muted">Nothing rejected with a reason yet.</li>}
      </ul>
      {bad.length > 0 && (
        <details>
          <summary>Notes on reads too wrong to correct ({bad.length})</summary>
          <ul className="small">
            {bad.slice(0, 50).map((i) => <li key={i.drive_item_id}><strong>{i.file_name}</strong>: {rejectionOf(i)!.note}</li>)}
          </ul>
        </details>
      )}
    </section>
  );
}
