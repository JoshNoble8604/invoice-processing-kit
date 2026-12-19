import { useEffect, useState } from "react";
import { Pick } from "./Pick";
import { postJson } from "./api";
import type { Invoice } from "@project/lib/review";
import { MIN_NOTE, REJECT_REASONS, mayResolve, ownerText, reasonOf, rejectionOf, type Draft, type RejectCode } from "@project/lib/rejections";
import type { PolicyView } from "./Policy";

/** Why the invoice is rejected (required), what that means, who it goes to, and a note saying what is wrong. */
export function RejectForm({ busy, policy, initial, onCancel, onReject }: {
  busy: boolean; policy: PolicyView | null;
  initial?: { code?: RejectCode; note?: string };
  onCancel: () => void; onReject: (code: RejectCode, note: string) => void;
}) {
  const [code, setCode] = useState<RejectCode | "">(initial?.code ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const reason = code ? reasonOf(code) : null;
  const owners = (policy?.policy as any)?.reject_owners ?? {};
  const names = policy?.policy?.names ?? {};
  const short = note.trim().length < MIN_NOTE;
  return (
    <div className="reject-form">
      <h4>Reject this invoice</h4>
      {/* A div, not a <label>: a label forwards every click inside it to its first control, so picking a
          reason re-clicked the Pick's button and the menu opened again over the note box. */}
      <div className="field">
        <span className="field-label">Why</span>
        <Pick ariaLabel="Why" placeholder="Choose a reason…" value={code} onChange={(v) => setCode(v as RejectCode)}
          options={REJECT_REASONS.filter((r) => !r.closes).map((r) => ({ value: r.code, label: r.label }))} />
      </div>
      {reason && (
        <p className="small muted">{reason.about}<br />
          <strong>Goes to:</strong> {ownerText({ owner: owners[reason.code] ?? "", owner_role: reason.owner_role }, names)}
          {" · "}<strong>Next:</strong> {reason.next}
          {reason.agent ? " The agent drafts the follow-up for them to send." : ""}
          {reason.extraction ? " Your note is used to improve the read." : ""}</p>
      )}
      <label className="field">
        <span className="field-label">Note (required)</span>
        <textarea rows={3} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)}
          placeholder={reason?.extraction ? "Which values were wrong, and how" : "What is wrong: the person who handles it acts on this"} />
      </label>
      <div className="actions">
        <button className="danger" disabled={busy || !code || short} onClick={() => code && onReject(code, note.trim())}>
          {busy ? "Recording…" : "Reject"}</button>
        <button className="ghost" disabled={busy} onClick={onCancel}>Cancel</button>
        {code && short && <span className="small muted">At least {MIN_NOTE} characters.</span>}
      </div>
    </div>
  );
}

/** A rejected invoice's rejection: who handles it, the agent's draft, and closing it with what was done. */
export function RejectionPanel({ invoice, policy, onResolved }: {
  invoice: Invoice; policy: PolicyView | null; onResolved: () => Promise<void>;
}) {
  const r = rejectionOf(invoice);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [what, setWhat] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const reason = r ? reasonOf(r.code) : null;
  const names = policy?.policy?.names ?? {};
  const me = policy?.you.id ?? "", role = policy?.you.role ?? "";

  async function redraft() {
    setDrafting(true);
    try {
      const x = await postJson<{ ok: boolean; draft: Draft }>("/rejection-draft", { drive_item_id: invoice.drive_item_id, rejection_id: r!.id, mode: "draft" });
      setDraft(x.draft);
    } catch (e) { setDraft({ ok: false, at: new Date().toISOString(), message: (e as Error).message }); }
    finally { setDrafting(false); }
  }
  useEffect(() => {
    setDraft(null);
    if (!r || !reason?.agent) return;
    // The draft kept for this rejection; none yet (just rejected) and allowed to: ask the agent now.
    const may = r.status === "open" && (policy?.you.role === "admin" || policy?.you.role === "approver");
    void postJson<{ ok: boolean; draft: Draft | null }>("/rejection-draft", { drive_item_id: invoice.drive_item_id, rejection_id: r.id, mode: "read" })
      .then((x) => { setDraft(x.draft); if (!x.draft && may) void redraft(); }).catch(() => undefined);
  }, [invoice.drive_item_id, r?.id]);

  if (!r || !reason) {
    return invoice.review_state === "rejected"
      ? <p className="small muted">Rejected before rejections needed a reason; nothing to resolve.</p> : null;
  }
  const canResolve = r.status === "open" && mayResolve(r, me, role);
  const canDraft = r.status === "open" && !!reason.agent && (role === "admin" || role === "approver");

  async function resolve() {
    setBusy(true); setMsg(null);
    try {
      const x = await postJson<{ ok: boolean; message: string }>("/decide", { drive_item_id: invoice.drive_item_id, decision: "resolve_rejection", note: what.trim() });
      setMsg({ ok: x.ok, text: x.ok ? "Resolved." : x.message || "Not resolved." });
      if (x.ok) { setWhat(""); await onResolved(); }
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    finally { setBusy(false); }
  }

  return (
    <div className={`rejection-panel ${r.status}`}>
      <h4>Rejection · <span className={r.status === "open" ? "bad" : "good"}>{r.status}</span></h4>
      <p className="small"><strong>{reason.label}.</strong> {r.note}</p>
      <p className="small muted">Rejected by {names[r.by] || r.by} on {new Date(r.at).toLocaleString()} · goes to <strong>{ownerText(r, names)}</strong></p>
      <p className="small"><strong>Next:</strong> {reason.next}</p>
      {reason.extraction && <p className="small muted">Logged as feedback on the read (Metrics → Rejections).</p>}
      {r.status !== "open" && r.resolution && (
        <p className="small"><strong>What was done:</strong> {r.resolution}
          <span className="muted"> · {names[r.resolved_by ?? ""] || r.resolved_by}{r.resolved_at ? `, ${new Date(r.resolved_at).toLocaleString()}` : ""}</span></p>
      )}
      {reason.agent && r.status === "open" && (
        <div className="rejection-draft">
          <h5>The agent's draft{draft?.to_hint ? <span className="muted"> · to {draft.to_hint}</span> : null}</h5>
          {drafting ? <p className="small muted">Drafting…</p>
            : draft?.ok ? (
              <>
                <p className="small"><strong>{draft.subject}</strong></p>
                <pre className="draft-body">{draft.body}</pre>
                <button className="ghost small" onClick={() => void navigator.clipboard?.writeText(`${draft.subject}\n\n${draft.body}`)}>Copy</button>
                <p className="small muted">Nothing has been sent. Check it, then send it yourself.
                  {r.code === "bank_details" ? " Never use the bank or contact details on this invoice: call the vendor on a number already on file." : ""}</p>
              </>
            ) : draft ? <p className="small bad">The agent could not draft it: {draft.message}</p>
            : <p className="small muted">No draft yet.</p>}
          {canDraft && <button className="ghost small" disabled={drafting} onClick={() => void redraft()}>{draft ? "Draft again" : "Draft it"}</button>}
        </div>
      )}
      {canResolve ? (
        <div className="resolve-form">
          <label className="field">
            <span className="field-label">What was done (required to resolve)</span>
            <textarea rows={2} value={what} maxLength={600} onChange={(e) => setWhat(e.target.value)} placeholder="e.g. Corrected invoice requested and received as INV-123" />
          </label>
          <button className="primary" disabled={busy || what.trim().length < MIN_NOTE} onClick={() => void resolve()}>{busy ? "Recording…" : "Resolve"}</button>
        </div>
      ) : r.status === "open" ? <p className="small muted">Only {ownerText(r, names)} or an admin can resolve it.</p> : null}
      {msg && <div className={`banner ${msg.ok ? "ok" : "error"}`}>{msg.text}</div>}
    </div>
  );
}
