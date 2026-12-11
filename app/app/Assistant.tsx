import { Fragment, useEffect, useRef, useState } from "react";
import { postJson } from "./api";
import { money, type Invoice } from "@project/lib/review";
import trayLogo from "./tray-logo.png";

// Ask Tray: the invoice-desk agent (functions/_agents/invoice-desk.ts) as a floating launcher
// and side sheet, the same shape as the Supplier Portal copilot. The agent reads the queue
// freely; a decision it wants to make comes back held, as a card here, and runs only when the
// person signed in approves it. Every held call must be decided before the agent goes on, so
// the answers are sent together once the last card has one.

type Pending = { id: string; toolName: string; input: any };
type AgentReply = { sessionId: string; status: "completed" | "awaiting-approval"; text: string; pendingApprovals: Pending[] };
type Turn = { question?: string; answer?: string; error?: string; note?: string };

const SUGGESTIONS = [
  "What needs attention first?",
  "Which invoices look like duplicates?",
  "What is waiting for approval, largest first?",
  "Does the largest invoice waiting look normal for its vendor?",
];

export default function Assistant({ invoices, onChanged }: {
  invoices: Invoice[];
  /** A decision went through: the queue should reload. */
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [sessionId, setSessionId] = useState<string | undefined>();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [decided, setDecided] = useState<Record<string, boolean>>({});
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [turns, pending, busy]);

  async function call(body: Record<string, unknown>, decidedSomething: boolean) {
    setBusy(true);
    try {
      const r = await postJson<AgentReply>("/agent", { sessionId, ...body });
      setSessionId(r.sessionId);
      if (r.text) setTurns((t) => [...t, { answer: r.text }]);
      setPending(r.status === "awaiting-approval" ? r.pendingApprovals : []);
      setDecided({});
      if (decidedSomething) onChanged();
    } catch (e) {
      setTurns((t) => [...t, { error: `Ask Tray could not answer: ${(e as Error).message}` }]);
    } finally {
      setBusy(false);
    }
  }

  function ask(question: string) {
    const text = question.trim();
    if (!text || busy || pending.length) return;
    setQ("");
    setTurns((t) => [...t, { question: text }]);
    void call({ prompt: text }, false);
  }

  function decide(p: Pending, approved: boolean) {
    const next = { ...decided, [p.id]: approved };
    setDecided(next);
    setTurns((t) => [...t, { note: `${approved ? "You approved" : "You declined"}: ${describe(p, invoices)}` }]);
    if (pending.every((x) => x.id in next)) {
      void call({ approvals: pending.map((x) => ({ id: x.id, approved: next[x.id], ...(next[x.id] ? {} : { reason: "Declined by the reviewer" }) })) },
        pending.some((x) => next[x.id]));
    }
  }

  function restart() {
    setSessionId(undefined); setTurns([]); setPending([]); setDecided({});
  }

  return (
    <>
      <button
        className={`copilot-launch ${open ? "is-open" : ""}`}
        data-tour="assistant"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Ask Tray"
        onClick={() => setOpen((o) => !o)}
      >
        <img className="copilot-launch-logo" src={trayLogo} alt="" aria-hidden="true" />
        <span>Ask Tray</span>
        {pending.length > 0 && !open && <span className="copilot-badge" aria-label="Waiting for you">{pending.length}</span>}
      </button>

      {open && (
        <>
          <div className="copilot-scrim" onClick={() => setOpen(false)} aria-hidden="true" />
          <aside className="copilot-sheet" role="dialog" aria-modal="true" aria-labelledby="copilot-title">
            <header className="copilot-head">
              <div className="copilot-brand">
                <span className="copilot-brand-mark"><img src={trayLogo} alt="Tray" /></span>
                <div>
                  <span className="eyebrow">Ask Tray</span>
                  <strong id="copilot-title">Invoice review</strong>
                </div>
              </div>
              <button className="copilot-x" aria-label="Close Ask Tray" onClick={() => setOpen(false)}>✕</button>
            </header>

            <div className="copilot-body" ref={scrollRef}>
              {turns.length === 0 && (
                <div className="copilot-intro">
                  <p>Ask about the queue or any invoice. I can approve or reject an invoice when you ask, but nothing is decided until you confirm it here.</p>
                  <div className="copilot-suggest">
                    {SUGGESTIONS.map((s) => (
                      <button key={s} className="chip" disabled={busy} onClick={() => ask(s)}>{s}</button>
                    ))}
                  </div>
                </div>
              )}

              {turns.map((turn, i) => (
                turn.question ? <div key={i} className="copilot-q">{turn.question}</div>
                : turn.answer ? <div key={i} className="copilot-a"><Rich text={turn.answer} /></div>
                : turn.error ? <div key={i} className="copilot-a copilot-a-error">{turn.error}</div>
                : <div key={i} className="copilot-note">{turn.note}</div>
              ))}

              {pending.map((p) => (
                <div key={p.id} className={`copilot-hold ${p.input?.decision === "reject" ? "is-reject" : ""}`}>
                  <span className="eyebrow">Needs your OK</span>
                  <strong>{describe(p, invoices)}</strong>
                  {p.input?.note && <p>{p.input.note}</p>}
                  {p.id in decided
                    ? <p className="muted small">{decided[p.id] ? "Approved" : "Declined"}, waiting for the others</p>
                    : (
                      <div className="copilot-hold-actions">
                        <button className="primary" onClick={() => decide(p, true)} disabled={busy}>
                          {p.input?.decision === "reject" ? "Reject invoice" : "Approve invoice"}
                        </button>
                        <button className="ghost" onClick={() => decide(p, false)} disabled={busy}>Don't</button>
                      </div>
                    )}
                </div>
              ))}

              {busy && <div className="copilot-a copilot-thinking"><span /><span /><span /></div>}
            </div>

            <div className="copilot-foot">
              <div className="copilot-foot-links">
                {turns.length > 0 && <button className="copilot-new" disabled={busy} onClick={restart}>Start new conversation</button>}
                <FeedbackForm />
              </div>
              <form className="copilot-form" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
                <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} disabled={busy || pending.length > 0}
                  placeholder={pending.length ? "Answer the request above first" : "Ask about an invoice…"} aria-label="Message" />
                <button className="primary" type="submit" disabled={busy || pending.length > 0 || !q.trim()} aria-label="Send">→</button>
              </form>
            </div>
          </aside>
        </>
      )}
    </>
  );
}

/** "Reject Contoso INV 1918, £7,000.00 (file.pdf)" from a held decide_invoice call. */
function describe(p: Pending, invoices: Invoice[]): string {
  const inv = invoices.find((i) => i.drive_item_id === p.input?.drive_item_id);
  const verb = p.input?.decision === "reject" ? "Reject" : p.input?.decision === "approve" ? "Approve" : p.toolName;
  if (!inv) return `${verb} ${p.input?.drive_item_id ?? ""}`;
  const s = inv.summary ?? {};
  return `${verb} ${[s.vendor_name, s.invoice_number].filter(Boolean).join(" ")}, ${money(s.total, s.currency)} (${inv.file_name})`;
}

/** The agent writes light markdown: paragraphs, "- " lists and **bold**. Nothing else is interpreted. */
function Rich({ text }: { text: string }) {
  const blocks: Array<{ list: boolean; lines: string[] }> = [];
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) { blocks.push({ list: false, lines: [] }); continue; }
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    const last = blocks[blocks.length - 1];
    if (item) { if (last?.list) last.lines.push(item[1]); else blocks.push({ list: true, lines: [item[1]] }); }
    else if (last && !last.list && last.lines.length) last.lines.push(line);
    else blocks.push({ list: false, lines: [line] });
  }
  return (
    <>
      {blocks.filter((b) => b.lines.length).map((b, i) => b.list
        ? <ul key={i}>{b.lines.map((l, j) => <li key={j}><Bold text={l} /></li>)}</ul>
        : <p key={i}>{b.lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}<Bold text={l} /></Fragment>)}</p>)}
    </>
  );
}

function Bold({ text }: { text: string }) {
  return <>{text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part))}</>;
}

/**
 * "Suggest an improvement": a reviewer says in their own words what the app should do. Sent
 * straight to /feedback (lib/feedback.ts), not through the agent, so it is kept as typed.
 */
function FeedbackForm() {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [area, setArea] = useState("other");
  const [state, setState] = useState<{ busy?: boolean; done?: boolean; error?: string }>({});
  async function send() {
    setState({ busy: true });
    try {
      const r = await postJson<{ ok: boolean; message: string }>("/feedback", { text, area });
      if (!r.ok) throw new Error(r.message || "It could not be saved.");
      setText(""); setState({ done: true });
    } catch (e) { setState({ error: (e as Error).message }); }
  }
  if (!open) {
    return <button className="copilot-new" onClick={() => { setOpen(true); setState({}); }}>
      {state.done ? "Thanks, passed on. Suggest another?" : "Suggest an improvement"}</button>;
  }
  return (
    <form className="feedback-form" onSubmit={(e) => { e.preventDefault(); void send().then(() => setOpen(false)); }}>
      <label className="small">What would make this app more useful to you?
        <textarea value={text} maxLength={2000} rows={3} onChange={(e) => setText(e.target.value)} autoFocus disabled={state.busy} />
      </label>
      <div className="feedback-row">
        <select value={area} onChange={(e) => setArea(e.target.value)} disabled={state.busy} aria-label="About">
          <option value="queue">The queue</option><option value="invoice">An invoice screen</option>
          <option value="checks">Checks and holds</option><option value="metrics">Metrics</option>
          <option value="assistant">Ask Tray</option><option value="other">Something else</option>
        </select>
        <button type="button" className="ghost" onClick={() => setOpen(false)} disabled={state.busy}>Cancel</button>
        <button type="submit" className="primary" disabled={state.busy || !text.trim()}>Send</button>
      </div>
      {state.error && <p className="small error">{state.error}</p>}
    </form>
  );
}
