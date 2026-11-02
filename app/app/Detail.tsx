import { fromRows, lineBalances, linesSum, sameAsRead, toRows, type LineRow } from "@project/lib/lines";
import { useEffect, useMemo, useRef, useState } from "react";
import { postJson } from "./api";
import DocView, { type FieldBox, type Marked } from "./DocView";
import type { Check, Label } from "@project/lib/checks";
import { locate, locateLineParts } from "@project/lib/locate";
import {
  CURRENCY_CODES, DATE_FIELDS, FIELD_GROUPS, REVIEW_FLOOR, bucketOf, matchesOnFile, nextStep, policyFields, confirmableFlags, findings, flaggedFields, label, linesFlagged, longDate, money, shortLabel,
  type FieldValue, type Invoice,
} from "@project/lib/review";

// One invoice: the PDF as received on the left, what the pipeline read on the right, and why
// it stopped at the top. A reviewer corrects a field where it stands; approving sends only the
// fields they changed, and the record keeps the value they replaced.

type PageWords = { v: number; pages: Array<{ n: number; w: Array<[string, number, number, number, number, number | null]> }> };
type Doc = { ok: boolean; content_base64: string; name: string; message: string; words: PageWords | null };

/** The words whose centre falls inside a box, in the order they were read. */
function wordsIn(words: PageWords | null, box: FieldBox): string {
  const page = words?.pages.find((p) => p.n === box.page);
  if (!page) return "";
  return page.w.filter(([, l, t, w, h]) => {
    const cx = l + w / 2, cy = t + h / 2;
    return cx >= box.left && cx <= box.left + box.width && cy >= box.top && cy <= box.top + box.height;
  }).map(([text]) => text).join(" ");
}

const MONEY_FINDINGS = new Set(["DUPLICATE_INVOICE", "ALREADY_PAID", "BANK_DETAILS_CHANGED"]);
const BUCKET_NAMES: Record<string, string> = { needs_review: "Needs review", needs_approval: "Needs approval", approved: "Approved",
  filed: "Filed", rejected: "Rejected" };

export default function Detail({ invoice, onBack, onDecided, all = [], onOpen, check = null, onChecked, toCheck = null }: {
  invoice: Invoice; onBack: () => void; onDecided: () => Promise<void>;
  /** Everything on file, for the invoices a duplicate or paid finding is about. */
  all?: Invoice[]; onOpen?: (driveItemId: string) => void;
  /** The newest check of this read on file, if anyone has checked it. */
  check?: Check | null; onChecked?: () => Promise<void>;
  /** Opened from the To check tab: how many are left, and the screen opens ready to check. */
  toCheck?: number | null;
}) {
  const s = invoice.summary ?? {};
  const fields = (invoice.fields ?? {}) as Record<string, FieldValue | any>;
  const flaggedRaw = useMemo(() => flaggedFields(invoice), [invoice]);
  const confirmableRed = useMemo(() => confirmableFlags(invoice), [invoice]);
  const issues = findings(invoice);
  const policy = useMemo(() => policyFields(invoice), [invoice]);
  const matches = useMemo(() => matchesOnFile(invoice, all), [invoice, all]);
  const step = nextStep(invoice);
  const warnings = invoice.validation?.warnings ?? [];
  const decisions = invoice.validation?.decisions ?? [];
  const lines: any[] = Array.isArray(fields.line_items) ? fields.line_items : [];

  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [words, setWords] = useState<PageWords | null>(null);
  // The PDF's own words, read in the browser when the pipeline kept none for this invoice.
  const [textWords, setTextWords] = useState<PageWords | null>(null);
  const [boxEdits, setBoxEdits] = useState<Record<string, FieldBox>>({});
  const [drawNote, setDrawNote] = useState<string | null>(null);
  // Fields the reviewer has ticked as read correctly; approving also confirms untouched amber ones.
  const [confirmedNow, setConfirmedNow] = useState<Set<string>>(new Set());
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  // Red, unless a person has confirmed the value (now, or on an earlier review).
  const flagged = useMemo(() => new Set([...flaggedRaw].filter((k) =>
    !confirmedNow.has(k) && (fields[k] as any)?.ok !== "human" && (fields[k] as any)?.by !== "human")), [flaggedRaw, confirmedNow, fields]);
  const [active, setActive] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(true);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  // The line items as the reviewer is editing them; null until a cell is touched.
  const [lineRows, setLineRows] = useState<LineRow[] | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  // Checking the read: every field editable whatever the decision, and saving records labels, not a decision.
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    let alive = true;
    setPdfBytes(null); setPdfError(null); setEdits({}); setLineRows(null); setNote(""); setResult(null); setActive(null);
    setWords(null); setTextWords(null); setBoxEdits({}); setDrawNote(null); setConfirmedNow(new Set());
    setChecking(toCheck !== null);
    postJson<Doc>("/document", { drive_item_id: invoice.drive_item_id })
      .then((d) => {
        if (!alive) return;
        if (!d.ok) { setPdfError(d.message || "The PDF could not be fetched."); return; }
        const bin = atob(d.content_base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        setPdfBytes(bytes);
        setWords(d.words ?? null);
      })
      .catch((e) => alive && setPdfError((e as Error).message));
    return () => { alive = false; };
  }, [invoice.drive_item_id]);

  // An outline for every field the pipeline found on the page, coloured like its input.
  // Stored boxes when FIN-P kept them; otherwise found in the PDF's own text, here, as the
  // pipeline would have. A reviewer's box always wins.
  const hasStoredBoxes = FIELD_GROUPS.some((g) => g.keys.some((k) => (fields[k] as any)?.b));
  const pageWords = words ?? textWords;
  const textCount = textWords ? textWords.pages.reduce((n, p) => n + p.w.length, 0) : null;

  // A box the reviewer has just drawn, or one a reviewer drew before, shows as theirs (green).
  const marks: Marked[] = useMemo(() => FIELD_GROUPS.flatMap((g) => g.keys).flatMap((k) => {
    const f = fields[k] as (FieldValue & { bb?: string }) | undefined;
    const found = !hasStoredBoxes && f && typeof f === "object" && "v" in f
      ? locate(textWords, f.by === "human" && f.was !== undefined && f.was !== null ? f.was : f.v) : null;
    const box = boxEdits[k] ?? (f && typeof f === "object" ? f.b : undefined) ?? found ?? undefined;
    if (!box) return [];
    const c = f && typeof f.c === "number" ? f.c : null;
    const tone: Marked["tone"] = boxEdits[k] || f?.by === "human" || f?.bb === "human" || (f as any)?.ok === "human" || confirmedNow.has(k) ? "human" : flagged.has(k) ? "flagged"
      : c !== null && c < REVIEW_FLOOR ? "low" : policy.has(k) ? "policy" : "ok";
    return [{ key: k, label: label(k), box, tone }];
  }).concat(lines.flatMap((l, i): Marked[] => {
    // Lines are found from the page words here, part by part, so every invoice with words on file
    // shows its lines without being read again. A box a reviewer drew (now, or kept on the line
    // by an earlier review) replaces them with one box, in the reviewer's colour.
    const key = `line:${i}`;
    const drawn = boxEdits[key] ?? (l && l.bb === "human" ? l.b : undefined);
    if (drawn) return [{ key, label: `Line ${i + 1}`, box: drawn, tone: "human" }];
    const n = (x: unknown) => (typeof x === "number" && isFinite(x) ? x : null);
    const off = lineBalances({ description: "", quantity: n(l.quantity), unit_price: n(l.unit_price), amount: n(l.amount) }) === false;
    return locateLineParts(pageWords, l).map((box, j) => ({ key, id: `${key}:${j}`, quiet: j > 0,
      label: `Line ${i + 1}`, box, tone: off ? "flagged" : "ok" }));
  })), [fields, flagged, boxEdits, confirmedNow, textWords, hasStoredBoxes, lines, pageWords, policy]);
  const boxed = new Set(marks.map((m) => m.key));

  // A box drawn with a field selected becomes that field's box, and the words inside it its value.
  function draw(box: FieldBox) {
    if (!active) return;
    if (active.startsWith("line:")) {
      // A line's box only says where it is printed; its values are corrected in its cells.
      setBoxEdits((x) => ({ ...x, [active]: box }));
      setDrawNote(`Box saved for ${label(active).toLowerCase()}. Correct its values in the line items below if they are wrong.`);
      return;
    }
    setBoxEdits((x) => ({ ...x, [active]: box }));
    const text = wordsIn(pageWords, box);
    if (text) {
      setEdits((x) => ({ ...x, [active]: text }));
      setDrawNote(`${label(active)} set from the box: “${text}”. Edit it if the words need tidying.`);
    } else {
      setDrawNote(pageWords && (textCount === null || textCount > 0) ? `No words were read inside that box; type the ${label(active).toLowerCase()} if it is wrong.`
        : `Box saved for ${label(active).toLowerCase()}. This PDF is a scan with no text of its own, so type the value if it is wrong.`);
    }
    inputs.current[active]?.focus();
  }

  function pick(key: string) {
    setActive(key);
    if (key.startsWith("line:")) {
      if (!openGroups.has("Line items")) toggleGroup("Line items", true);
      inputs.current[key]?.focus({ preventScroll: false });
      return;
    }
    const g = groupOf(key);
    if (g && !openGroups.has(g)) toggleGroup(g, true);
    inputs.current[key]?.focus({ preventScroll: false });
  }

  // The day a date field was read as: the field's own, or the summary's for rows read before fields kept it.
  const isoOf = (k: string): string | null => {
    const iso = (fields[k] as any)?.iso ?? (k === "Inv_Invoice_Date" ? s.invoice_date : k === "Inv_Due_Date" ? s.due_date : null);
    return iso && /^\d{4}-\d{2}-\d{2}$/.test(String(iso)) ? String(iso) : null;
  };
  // Picking the day a date was already read as is not a correction.
  const changed = Object.keys(edits).filter((k) => edits[k] !== String(fields[k]?.v ?? "") && !(DATE_FIELDS.has(k) && edits[k] === isoOf(k)));
  const rows = lineRows ?? toRows(lines);
  const parsedLines = fromRows(rows);
  const linesChanged = lineRows !== null && !sameAsRead(lineRows, lines);
  const editLine = (i: number, key: keyof LineRow, value: string) =>
    setLineRows((x) => (x ?? toRows(lines)).map((r, j) => (j === i ? { ...r, [key]: value } : r)));
  const addLine = () => setLineRows((x) => [...(x ?? toRows(lines)), { description: "", quantity: "", unit_price: "", amount: "" }]);
  const removeLine = (i: number) => setLineRows((x) => (x ?? toRows(lines)).filter((_, j) => j !== i));
  const printedSubtotal = Number.parseFloat(String(edits.Inv_Subtotal ?? (fields.Inv_Subtotal as any)?.v ?? ""));
  const printedTotal = Number.parseFloat(String(edits.Inv_Total ?? (fields.Inv_Total as any)?.v ?? ""));
  const reboxed = Object.keys(boxEdits);

  // Amber: read below the floor, and nobody has corrected or confirmed it yet.
  const isLow = (k: string) => {
    const f = fields[k] as (FieldValue & { ok?: string }) | undefined;
    if (!f || typeof f !== "object") return false;
    return f.by !== "human" && f.ok !== "human" && typeof f.c === "number" && f.c < REVIEW_FLOOR;
  };
  const presentKeys = (keys: string[]) => keys.filter((k) => fields[k] && typeof fields[k] === "object" && "v" in fields[k]);
  // Amber fields still standing when the reviewer approves: approving says they were checked.
  const lowUntouched = FIELD_GROUPS.flatMap((g) => presentKeys(g.keys)).filter((k) => isLow(k) && !changed.includes(k));

  // Sections open by default only where something needs looking at: an amber or red field.
  useEffect(() => {
    const open = new Set<string>();
    FIELD_GROUPS.forEach((g) => { if (presentKeys(g.keys).some((k) => isLow(k) || flagged.has(k))) open.add(g.title); });
    if (linesFlagged(invoice)) open.add("Line items");
    setOpenGroups(open);
  }, [invoice.drive_item_id]);
  const toggleGroup = (title: string, open: boolean) => setOpenGroups((x) => {
    const n = new Set(x); if (open) n.add(title); else n.delete(title); return n;
  });
  const groupOf = (k: string) => FIELD_GROUPS.find((g) => g.keys.includes(k))?.title;
  const settled = invoice.review_state === "approved" || invoice.review_state === "rejected";
  // A settled invoice cannot be changed, but its read can still be checked.
  const locked = settled && !checking;

  async function decide(decision: "approve" | "reject", why?: string) {
    if (linesChanged && parsedLines.bad.length) {
      setResult({ ok: false, text: `Line ${parsedLines.bad.map((i) => i + 1).join(", ")} has a number that is not a number. Fix it, or clear the cell.` });
      return;
    }
    setBusy(true); setResult(null);
    try {
      const corrections = Object.fromEntries(changed.map((k) => [k, edits[k]]));
      const r = await postJson<{ ok: boolean; review_state: string; moved_to: string | null; message: string }>(
        "/decide", { drive_item_id: invoice.drive_item_id, decision, corrections, boxes: boxEdits, note: [why, note].filter(Boolean).join(" — "),
          ...(linesChanged ? { lines: parsedLines.lines } : {}),
          // The invoice as it was opened: FIN-API refuses the decision if someone else has acted since.
          expect: { review_state: invoice.review_state, decisions: (invoice.validation?.decisions ?? []).length },
          // Rejecting confirms only what was ticked; approving also vouches for untouched amber fields.
          confirmed: [...new Set([...confirmedNow, ...(decision === "approve" ? lowUntouched : [])])].filter((k) => !changed.includes(k)) });
      setResult({ ok: r.ok, text: r.ok
        ? `${decision === "approve" ? "Approved" : "Rejected"}${r.moved_to ? ` and filed to ${r.moved_to}` : ""}.`
        : r.message || "The decision was not recorded." });
      if (r.ok) await onDecided();
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  // Every field shown is labelled: left alone it was right, changed it is what the page says,
  // cleared it is not on the page. Line items go only when they were corrected.
  async function saveCheck() {
    if (linesChanged && parsedLines.bad.length) {
      setResult({ ok: false, text: `Line ${parsedLines.bad.map((i) => i + 1).join(", ")} has a number that is not a number. Fix it, or clear the cell.` });
      return;
    }
    const labels: Record<string, Label> = {};
    FIELD_GROUPS.flatMap((g) => presentKeys(g.keys)).forEach((k) => {
      labels[k] = changed.includes(k) ? (edits[k].trim() === "" ? null : edits[k].trim()) : 1;
    });
    setBusy(true); setResult(null);
    try {
      const r = await postJson<{ ok: boolean; message: string }>("/check", { drive_item_id: invoice.drive_item_id, file_name: invoice.file_name,
        labels, ...(linesChanged ? { lines: parsedLines.lines } : {}) });
      const wrong = changed.length + (linesChanged ? 1 : 0);
      setResult({ ok: r.ok, text: r.ok ? `Check saved: ${Object.keys(labels).length - changed.length} fields right${wrong ? `, ${changed.length} corrected${linesChanged ? ", line items corrected" : ""}` : ""}. Nothing was approved or moved.`
        : r.message || "The check was not saved." });
      if (r.ok) { setEdits({}); setLineRows(null); await onChecked?.(); }
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="detail">
      <div className="detail-head">
        <button className="link" onClick={onBack}>← Back to the queue</button>
        <div>
          <p className="eyebrow">{String(s.document_kind ?? "invoice").replace(/_/g, " ")}</p>
          <h1>{s.vendor_name ?? invoice.file_name}</h1>
          <p className="muted">
            {s.invoice_number ? `#${s.invoice_number} · ` : ""}{money(s.total, s.currency)}
            {s.invoice_date ? ` · dated ${s.invoice_date}` : ""}{s.due_date ? ` · due ${s.due_date}` : ""}
          </p>
        </div>
        <span className={`state ${invoice.review_state ?? ""}`}>{stateLabel(invoice)}</span>
      </div>

      <div className="split">
        <section className="pdf" aria-label="Invoice as received">
          <div className="pdf-bar">
            <span className="muted small">{invoice.file_name}</span>
            {marks.length > 0
              ? <label className="small toggle"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show where every field was read</label>
              : pdfBytes && !hasStoredBoxes && textWords === null ? <span className="muted small">Finding the fields on the page…</span>
              : pdfBytes && <span className="muted small">No field positions: this PDF is a scan read before positions were kept.</span>}
          </div>
          {pdfBytes && !locked && (
            <p className={`draw-hint small ${active ? "on" : ""}`}>
              {active ? <>Drag on the page to mark where <strong>{label(active)}</strong> is printed{pageWords && (textCount === null || textCount > 0) ? "; the words inside fill the field" : ""}.</>
                : "Select a field, then drag on the page to mark where it is printed."}
            </p>
          )}
          {drawNote && <p className="muted small">{drawNote}</p>}
          <div className="pdf-scroll">
            {pdfBytes ? <DocView bytes={pdfBytes} marks={marks} active={active} onPick={pick} showAll={showAll}
                onTextLayer={words ? undefined : setTextWords}
                onDraw={active && !locked && !busy ? draw : undefined} />
              : <div className="pdf-empty">{pdfError ?? "Loading the PDF…"}</div>}
          </div>
          {invoice.ledger?.note && <p className="muted small">{invoice.ledger.note}</p>}
        </section>

        <section className="facts" aria-label="What was read">
          {issues.length > 0 && (
            <div className="issues">
              {issues.map((f, i) => (
                <div key={i} className={`issue ${MONEY_FINDINGS.has(f.code ?? "") ? "red" : "amber"}`}>
                  <strong>{codeTitle(f.code)}</strong> {f.message}
                </div>
              ))}
            </div>
          )}
          {step && !settled && <p className="next-step"><strong>What to do:</strong> {step}</p>}
          {matches.length > 0 && (
            <div className="matches">
              <h3>On file already</h3>
              <table className="queue">
                <thead><tr><th>Vendor</th><th>Invoice</th><th className="num">Amount</th><th>Date</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {matches.map((m) => (
                    <tr key={m.drive_item_id}>
                      <td><strong>{m.summary?.vendor_name ?? "—"}</strong><small className="file">{m.file_name}</small></td>
                      <td>{m.summary?.invoice_number ?? "—"}{m.summary?.document_kind && m.summary.document_kind !== "invoice" &&
                        <small className="file">{String(m.summary.document_kind).replace(/_/g, " ")}</small>}</td>
                      <td className="num">{money(m.summary?.total, m.summary?.currency)}</td>
                      <td>{m.summary?.invoice_date ? longDate(String(m.summary.invoice_date)) : "—"}</td>
                      <td>{BUCKET_NAMES[bucketOf(m)]}</td>
                      <td>{onOpen && <button type="button" className="link small" onClick={() => onOpen(m.drive_item_id)}>Open</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!settled && (invoice.validation?.errors ?? []).some((e) => e.code === "DUPLICATE_INVOICE") && (
                <button type="button" className="ghost" disabled={busy}
                  onClick={() => void decide("reject", `Duplicate of ${matches[0].file_name}`)}>Reject as a duplicate</button>
              )}
            </div>
          )}
          {warnings.length > 0 && (
            <details className="warnings">
              <summary>{warnings.length} note{warnings.length === 1 ? "" : "s"} that did not stop it</summary>
              <ul>{warnings.map((w, i) => <li key={i}>{w.message}</li>)}</ul>
            </details>
          )}

          {FIELD_GROUPS.map((g) => {
            const keys = presentKeys(g.keys);
            if (!keys.length) return null;
            const amber = keys.filter((k) => isLow(k) && !confirmedNow.has(k)).length;
            const red = keys.filter((k) => flagged.has(k)).length;
            return (
              <details className="group" key={g.title} open={openGroups.has(g.title)}
                onToggle={(e) => toggleGroup(g.title, (e.currentTarget as HTMLDetailsElement).open)}>
                <summary><h3>{g.title}</h3>
                  {red > 0 && <span className="conf flag">{red} to check</span>}
                  {amber > 0 && <span className="conf lowc">{amber} low confidence</span>}
                </summary>
                {keys.map((k) => {
                  const f = fields[k] as FieldValue & { ok?: string };
                  const c = typeof f.c === "number" ? f.c : null;
                  const ticked = confirmedNow.has(k);
                  const low = isLow(k) && !ticked;
                  const value = edits[k] ?? String(f.v ?? "");
                  return (
                    <label key={k} className={`field ${flagged.has(k) ? "flagged" : ""} ${policy.has(k) ? "policy" : ""} ${low ? "low" : ""} ${ticked ? "confirmed" : ""} ${active === k ? "active" : ""}`}>
                      <span className="field-label">{shortLabel(k)}
                        {c !== null && f.by !== "human" && f.ok !== "human" && <span className="conf">{Math.round(c * 100)}%</span>}
                        {f.by === "human" && <span className="conf human">corrected</span>}
                        {f.ok === "human" && f.by !== "human" && <span className="conf human">confirmed</span>}
                        {!boxed.has(k) && pdfBytes && marks.length > 0 && <span className="conf none">not found on the page</span>}
                        {(isLow(k) || ticked || (confirmableRed.has(k) && f.ok !== "human" && f.by !== "human")) && !settled && !checking && !changed.includes(k) && (
                          <button type="button" className={`confirm ${ticked ? "on" : ""}`}
                            title={ticked ? "Undo: not checked yet" : "I checked this against the page and it is right"}
                            onClick={(e) => { e.preventDefault(); setConfirmedNow((x) => { const n = new Set(x); if (n.has(k)) n.delete(k); else n.add(k); return n; }); }}>
                            {ticked ? "✓ Confirmed" : "✓ Correct"}
                          </button>
                        )}
                      </span>
                      {DATE_FIELDS.has(k) && (edits[k] !== undefined ? /^\d{4}-\d{2}-\d{2}$/.test(edits[k]) : isoOf(k)) ? (
                        <input type="date" value={edits[k] ?? isoOf(k) ?? ""} disabled={locked || busy}
                          ref={(el) => { inputs.current[k] = el; }}
                          onFocus={() => setActive(k)}
                          onChange={(e) => setEdits((x) => ({ ...x, [k]: e.target.value }))} />
                      ) : k === "Inv_Currency" ? (
                        <select value={value} disabled={locked || busy}
                          ref={(el) => { inputs.current[k] = el as unknown as HTMLInputElement; }}
                          onFocus={() => setActive(k)}
                          onChange={(e) => setEdits((x) => ({ ...x, [k]: e.target.value }))}>
                          {!CURRENCY_CODES.includes(String(f.v ?? "")) && <option value={String(f.v ?? "")}>{f.v ? `${String(f.v)} (as printed)` : "Not read"}</option>}
                          {CURRENCY_CODES.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                      ) : (
                        <input value={value} disabled={locked || busy}
                          ref={(el) => { inputs.current[k] = el; }}
                          onFocus={() => setActive(k)}
                          onChange={(e) => setEdits((x) => ({ ...x, [k]: e.target.value }))} />
                      )}
                      {f.by === "human" && f.was !== undefined && <small className="muted">was {String(f.was ?? "empty")}</small>}
                      {(() => {
                        // The date as the pipeline read it, beside the date as printed. Rows read before
                        // fields kept it fall back to the summary's.
                        // The picker shows the day it was read as; this says what was printed, and whether the
                        // day/month order was a guess.
                        if (!DATE_FIELDS.has(k)) return null;
                        const iso = isoOf(k);
                        if (!iso || changed.includes(k) || f.by === "human") return null;
                        const assumed = (f as any).assumed || String(s.date_order ?? "").startsWith("assumed");
                        return <small className={assumed ? "conf lowc" : "muted"}>
                          Printed “{String(f.v ?? "")}”, read as {longDate(iso)}{assumed ? `; day and month order assumed (${String(s.date_order).replace(/^assumed /, "")}), check the page` : ""}</small>;
                      })()}
                    </label>
                  );
                })}
              </details>
            );
          })}

          {(lines.length > 0 || !locked) && (() => {
            const sum = linesSum(parsedLines.lines);
            const against = Number.isFinite(printedSubtotal) ? { name: "subtotal", n: printedSubtotal }
              : Number.isFinite(printedTotal) ? { name: "total", n: printedTotal } : null;
            const adds = against ? Math.abs(sum - against.n) <= 0.02 : null;
            const red = linesFlagged(invoice) && !linesChanged;
            const editable = !locked && !busy;
            return (
            <details className={`group ${red ? "flagged" : ""}`} open={openGroups.has("Line items")}
              onToggle={(e) => toggleGroup("Line items", (e.currentTarget as HTMLDetailsElement).open)}>
              <summary><h3>Line items</h3><span className="muted small">{rows.length}</span>
                {red && <span className="conf flag">don't add up</span>}
                {(linesChanged || (fields as any).Inv_Line_Items_Review?.by === "human") && <span className="conf human">corrected</span>}</summary>
              <div className="table-wrap">
                <table className="lines">
                  <thead><tr><th>Description</th><th className="num">Qty</th><th className="num">Unit</th><th className="num">Amount</th>{editable && <th />}</tr></thead>
                  <tbody>
                    {rows.map((r, i) => {
                      const l = parsedLines.lines[i];
                      const off = lineBalances(l) === false || parsedLines.bad.includes(i);
                      return (
                        <tr key={i} className={`${off ? "bad" : ""} ${active === `line:${i}` ? "active" : ""}`.trim()}
                          onClick={() => setActive(`line:${i}`)} onFocus={() => setActive(`line:${i}`)}>
                          {editable ? <>
                            <td><input className="cell" value={r.description} aria-label={`Line ${i + 1} description`} ref={(el) => { inputs.current[`line:${i}`] = el; }} onChange={(e) => editLine(i, "description", e.target.value)} /></td>
                            <td className="num"><input className="cell num" value={r.quantity} aria-label={`Line ${i + 1} quantity`} onChange={(e) => editLine(i, "quantity", e.target.value)} /></td>
                            <td className="num"><input className="cell num" value={r.unit_price} aria-label={`Line ${i + 1} unit price`} onChange={(e) => editLine(i, "unit_price", e.target.value)} /></td>
                            <td className="num"><input className="cell num" value={r.amount} aria-label={`Line ${i + 1} amount`} onChange={(e) => editLine(i, "amount", e.target.value)} /></td>
                            <td><button type="button" className="link small" title="Remove this line" onClick={() => removeLine(i)}>×</button></td>
                          </> : <>
                            <td>{l.description}</td>
                            <td className="num">{l.quantity ?? "—"}</td>
                            <td className="num">{money(l.unit_price, s.currency)}</td>
                            <td className="num">{money(l.amount, s.currency)}</td>
                          </>}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="small lines-foot">
                {editable && <button type="button" className="link small" onClick={addLine}>+ Add a line</button>}
                <span className={adds === false ? "conf flag" : adds ? "conf human" : "muted"}>
                  Lines add up to {money(sum, s.currency)}{against ? `; ${against.name} ${money(against.n, s.currency)}` : ""}{adds ? " ✓" : ""}
                </span>
              </p>
            </details>
            );
          })()}

          {decisions.length > 0 && (
            <details className="group">
              <summary><h3>History</h3><span className="muted small">{decisions.length}</span></summary>
              <ul className="history">
                {decisions.map((d, i) => (
                  <li key={i}><strong>{d.decision}</strong> by {d.by} · {new Date(d.at).toLocaleString()}
                    {d.corrected?.length ? ` · corrected ${d.corrected.map(label).join(", ")}` : ""}
                    {(d as any).confirmed?.length ? ` · confirmed ${(d as any).confirmed.map(label).join(", ")}` : ""}
                    {(d as any).lines_corrected ? " · corrected the line items" : ""}
                    {(d as any).reboxed?.length ? ` · marked ${(d as any).reboxed.map(label).join(", ")} on the page` : ""}{d.note ? ` — “${d.note}”` : ""}</li>
                ))}
              </ul>
            </details>
          )}

          {checking ? (
          <div className="decide check">
            <h3>Check the read{toCheck !== null ? <span className="muted small"> · {toCheck} left to check</span> : null}</h3>
            <p className="muted small">Compare every field with the page. Leave a field that is right; correct one that is wrong;
              clear one that is not on the page. Saving records what the page says, apart from the invoice's record:
              nothing is approved, rejected or moved, and the decision is untouched.</p>
            {(changed.length > 0 || linesChanged) && <p className="small">{[changed.length > 0 && `${changed.length} field${changed.length === 1 ? "" : "s"} corrected`,
              linesChanged && "line items corrected"].filter(Boolean).join(", ")}; every other field will be recorded as right.</p>}
            {result && <div className={`banner ${result.ok ? "ok" : "error"}`}>{result.text}</div>}
            <div className="actions">
              <button className="primary" disabled={busy} onClick={() => void saveCheck()}>{busy ? "Saving…" : toCheck !== null ? "Save and next" : "Save check"}</button>
              <button className="ghost" disabled={busy} onClick={() => { setChecking(false); setEdits({}); setLineRows(null); setResult(null); }}>Stop checking</button>
            </div>
          </div>
          ) : (
          <div className="decide">
            {check && <p className="small checked-line">Read checked by {check.checked_by} on {new Date(check.checked_at).toLocaleDateString()}:{" "}
              {Object.values(check.labels).filter((v) => v !== 1).length} field{Object.values(check.labels).filter((v) => v !== 1).length === 1 ? "" : "s"} corrected{check.lines ? ", line items corrected" : ""}.</p>}
            <button className="ghost" disabled={busy} onClick={() => { setChecking(true); setEdits({}); setLineRows(null); setResult(null); }}>
              {check ? "Check the read again" : "Check the read"}</button>
            <h3>{settled ? "Change the decision" : "Decide"}</h3>
            {(changed.length > 0 || reboxed.length > 0 || linesChanged) && <p className="muted small">
              {[changed.length > 0 && `${changed.length} field${changed.length === 1 ? "" : "s"} corrected`,
                reboxed.length > 0 && `${reboxed.length} box${reboxed.length === 1 ? "" : "es"} redrawn`,
                linesChanged && "line items corrected"].filter(Boolean).join(", ")}
              ; only these are sent, the old values and boxes are kept, and the next invoice from this vendor is read with them in mind.</p>}
            {!settled && lowUntouched.length > 0 && <p className="muted small">
              Approving also confirms {lowUntouched.length === 1 ? "the low-confidence field" : `the ${lowUntouched.length} low-confidence fields`} you left as read
              ({lowUntouched.map(label).join(", ")}). Correct any that are wrong first.</p>}
            <label className="field">
              <span className="field-label">Note</span>
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional — what you checked, or why you rejected it" />
            </label>
            {result && <div className={`banner ${result.ok ? "ok" : "error"}`}>{result.text}</div>}
            <div className="actions">
              <button className="primary" disabled={busy} onClick={() => void decide("approve")}>
                {busy ? "Recording…" : s.payable === false ? "Approve to file" : "Approve for payment"}
              </button>
              <button className="ghost" disabled={busy} onClick={() => void decide("reject")}>Reject</button>
            </div>
            <p className="muted small">Approving records the decision and files the PDF to Processed. Nothing is paid or sent to an ERP from here.</p>
          </div>
          )}
        </section>
      </div>
    </main>
  );
}

function stateLabel(inv: Invoice): string {
  switch (inv.review_state) {
    case "pending": return "Needs review";
    case "approved": return "Approved by a reviewer";
    case "rejected": return "Rejected";
    case "auto_approved": return inv.summary?.payable === false ? "Filed automatically" : "Approved automatically";
    default: return inv.review_state ?? "—";
  }
}

const TITLES: Record<string, string> = {
  NOT_A_BILL: "Not a bill.", DUPLICATE_INVOICE: "Duplicate.", ALREADY_PAID: "Already paid.", BANK_DETAILS_CHANGED: "Bank details changed.",
  VENDOR_IS_CUSTOMER: "Vendor looks wrong.", DOES_NOT_ADD_UP: "Doesn't add up.", SUSPECTED_MISREAD: "Possible misread.",
  OVER_APPROVAL_LIMIT: "Over the approval limit.", DUE_DATE_IMPLAUSIBLE: "Due date looks wrong.", DUE_BEFORE_INVOICE: "Due date looks wrong.",
  TAX_RATE_MISMATCH: "Tax doesn't match its rate.", MISSING_REQUIRED: "Missing.", BAD_DATE: "Unreadable date.",
  IBAN_CHECKSUM: "IBAN fails its check.", ROUTING_CHECKSUM: "Routing number fails its check.", VAT_CHECKSUM: "VAT number fails its check.",
};
function codeTitle(code?: string): string { return TITLES[code ?? ""] ?? ""; }
