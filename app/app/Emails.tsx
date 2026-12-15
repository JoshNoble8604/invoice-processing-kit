import { useEffect, useMemo, useState } from "react";
import { getJson } from "./api";
import Help from "./Help";
import type { Invoice } from "@project/lib/review";

// What FIN-MAIL did with each email in the AP mailbox's "AP Invoices" folder: invoices taken
// into New Invoices, other mail filed, and anything unsure left for a person in the mailbox's
// "AP Invoices/Check" folder. The list is read from mail_intake through FIN-API "emails".

export type EmailFile = { name: string; drive_item_id: string; ok: boolean; why: string };
export type Email = {
  message_key: string; received_at: string; from_address: string; from_name: string; subject: string;
  route: "take" | "not_invoices" | "check" | string; kind: string; confidence: number | null;
  files: EmailFile[]; folder: string; at: string; detail: string;
};

type Tab = "all" | "check" | "take" | "not_invoices";
const TABS: { key: Tab; label: string }[] = [
  { key: "check", label: "To check" },
  { key: "take", label: "Taken as invoices" },
  { key: "not_invoices", label: "Not invoices" },
  { key: "all", label: "All" },
];
const ROUTE: Record<string, { text: string; tone: string }> = {
  take: { text: "Taken", tone: "" },
  not_invoices: { text: "Not an invoice", tone: "" },
  check: { text: "Needs a person", tone: "amber" },
};

function when(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
const kindText = (k: string) => (k ? k.replace(/_/g, " ") : "—");

export async function loadEmails(): Promise<{ emails: Email[]; message: string }> {
  try {
    const r = await getJson<{ ok: boolean; message: string; emails: Email[] }>("/emails");
    return { emails: r.emails ?? [], message: r.ok ? "" : r.message || "Couldn't read the emails." };
  } catch (e) {
    return { emails: [], message: (e as Error).message };
  }
}

export default function Emails({ invoices, onOpen, onBack, onLoaded }: {
  invoices: Invoice[]; onOpen: (id: string) => void; onBack: () => void; onLoaded?: (emails: Email[]) => void;
}) {
  const [emails, setEmails] = useState<Email[] | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("check");

  async function refresh() {
    const r = await loadEmails();
    setEmails(r.emails);
    setError(r.message);
    onLoaded?.(r.emails);
  }
  useEffect(() => { void refresh(); }, []);

  const onFile = useMemo(() => new Set(invoices.map((i) => i.drive_item_id)), [invoices]);
  const count = (t: Tab) => (emails ?? []).filter((e) => t === "all" || e.route === t).length;
  const rows = (emails ?? []).filter((e) => tab === "all" || e.route === tab);

  return (
    <main className="metrics policy">
      <div className="metrics-head">
        <h1>Emails <Help title="Emails">
          <p>Every few minutes the AP mailbox's <strong>AP Invoices</strong> folder is swept. Each email is read and sorted:</p>
          <ul>
            <li><strong>Taken as invoices</strong>: its PDFs went to New Invoices and are read like any other invoice. The email moves to <em>AP Invoices/Processed</em>.</li>
            <li><strong>Not invoices</strong>: statements, remittances, reminders and other mail, or emails with no PDF. Filed in <em>AP Invoices/Not invoices</em>.</li>
            <li><strong>To check</strong>: the sort wasn't sure, or a file failed to arrive. The email waits in <em>AP Invoices/Check</em>. Look at it, and if it holds an invoice, drag it back into <em>AP Invoices</em> or save the PDF to New Invoices.</li>
          </ul>
          <p>Nothing is dropped: every email ends in one of the three folders, and is listed here.</p>
        </Help></h1>
        <p className="muted small">What happened to each email sent to the AP mailbox, newest first.</p>
        <div className="tabs">
          {TABS.map((t) => (
            <button key={t.key} className={tab === t.key ? "active" : ""} onClick={() => setTab(t.key)}>
              {t.label}{emails ? ` (${count(t.key)})` : ""}
            </button>
          ))}
          <button className="ghost" onClick={() => void refresh()}>Refresh</button>
          <button className="ghost" onClick={onBack}>Back to the queue</button>
        </div>
      </div>

      {error && <div className="banner error" role="alert">{error}</div>}

      {emails === null ? <div className="empty">Loading emails…</div> : rows.length === 0 ? (
        <div className="empty">{tab === "check" ? "No email is waiting for a person." : "No emails here."}</div>
      ) : (
        <div className="table-wrap">
          <table className="queue">
            <thead>
              <tr><th>From</th><th>Subject</th><th>What it was</th><th>What happened</th><th>Received</th></tr>
            </thead>
            <tbody>
              {rows.map((e) => {
                const r = ROUTE[e.route] ?? { text: e.route, tone: "" };
                return (
                  <tr key={e.message_key}>
                    <td>
                      <strong>{e.from_name || e.from_address || "—"}</strong>
                      {e.from_name && <small className="file">{e.from_address}</small>}
                    </td>
                    <td>{e.subject || <span className="muted">(no subject)</span>}</td>
                    <td>
                      {kindText(e.kind)}
                      {e.confidence !== null && <small className="file">{Math.round(e.confidence * 100)}% sure</small>}
                    </td>
                    <td>
                      <span className={`why ${r.tone}`}>{r.text}</span>
                      {e.detail && <small className="file">{e.detail}</small>}
                      {e.files.map((f) => (
                        <small key={f.drive_item_id || f.name} className="file">
                          {f.ok ? (onFile.has(f.drive_item_id)
                            ? <button className="link" onClick={() => onOpen(f.drive_item_id)}>{f.name}</button>
                            : <>{f.name} <span className="muted">(being read)</span></>)
                            : <span className="why red">{f.name}: {f.why || "did not arrive"}</span>}
                        </small>
                      ))}
                    </td>
                    <td className="muted">{when(e.received_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
