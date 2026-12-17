import type { Email } from "./Emails";
import Help from "./Help";
import { ROLE_NAME } from "./Policy";
import { cellNumber, fromRows, moneyIn, lineBalances, linesSum, sameAsRead, toRows, type LineRow } from "@project/lib/lines";
import { useEffect, useMemo, useRef, useState } from "react";
import { postJson } from "./api";
import { RejectForm, RejectionPanel } from "./Rejection";
import type { PolicyView } from "./Policy";
import type { RejectCode } from "@project/lib/rejections";
import DocView, { type FieldBox, type Marked } from "./DocView";
import type { Check, Label } from "@project/lib/checks";
import { checksView } from "@project/lib/passed";
import { suggestionsFor } from "@project/lib/suggest";
import { controlsView, describeDecision } from "@project/lib/controls";
import { lineParts, locate, locateNear, locatePercent, nearAnchor, type LinePart } from "@project/lib/locate";
import {
  CURRENCY_CODES, CUSTOM_GROUP, DATE_FIELDS, FIELD_GROUPS, REVIEW_FLOOR, bucketOf, netsuiteBillUrl, matchesOnFile, nextStep, policyFields, billToName, confirmableFlags, fieldText, findings, flaggedFields, label, MONEY_FIELDS, linesFlagged, longDate, money, shortLabel,
  type FieldValue, type Invoice,
} from "@project/lib/review";

/** A reviewer's correction of the document kind (rules: DOCUMENT_KIND_FIELD, DOCUMENT_KINDS in lib/validation.js). */
const KIND_FIELD = "Inv_Document_Kind";
const DOCUMENT_KINDS = ["invoice", "receipt", "payment_confirmation", "credit_note", "statement", "purchase_order", "quote", "not_a_bill"];

// One invoice: the PDF as received on the left, what the pipeline read on the right, and why
// it stopped at the top. A reviewer corrects a field where it stands; approving sends only the
// fields they changed, and the record keeps the value they replaced.

type PageWords = { v: number; pages: Array<{ n: number; w: Array<[string, number, number, number, number, number | null]> }>;
  /** Every line, filed by FIN-P when the record keeps only the first ones. */
  line_items?: Array<{ description?: string; quantity?: number | null; unit_price?: number | null; amount?: number | null }> };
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

/** The parts of a line item, in the order the table shows them. */
const LINE_PARTS: LinePart[] = ["description", "quantity", "unit_price", "amount"];
/** Sections shown in full even when the read found nothing in them. */
// The admins' own fields always show, so a required one the read missed can be filled in.
const ALWAYS_SHOWN = new Set(["Bill", "Amounts", CUSTOM_GROUP]);
const MONEY_FINDINGS = new Set(["DUPLICATE_INVOICE", "POSSIBLE_DUPLICATE", "ALREADY_PAID", "BANK_DETAILS_CHANGED"]);
const BUCKET_NAMES: Record<string, string> = { needs_review: "Needs review", needs_approval: "Needs approval", approved: "Approved",
  filed: "Filed", rejected: "Rejected" };

// The ledger note is written by FIN-API as "<state> by <Tray user id> at <ISO time>". Show the
// person's name (the approval policy's names, as the rejection panel uses) and a local time.
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const ISO = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g;
export function readableLedgerNote(note: string, names: Record<string, string>): string {
  return note.replace(UUID, (id) => names[id] || names[id.toLowerCase()] || "a reviewer")
    .replace(ISO, (t) => new Date(t).toLocaleString());
}

export default function Detail({ invoice, onBack, onDecided, all = [], onOpen, check = null, onChecked, toCheck = null, allChecks, policy: approvalPolicy = null, email = null }: {
  invoice: Invoice; onBack: () => void; onDecided: () => Promise<void>;
  /** The approval policy and who is signed in: who rejections go to, and who may resolve them. */
  policy?: PolicyView | null;
  /** Everything on file, for the invoices a duplicate or paid finding is about. */
  all?: Invoice[]; onOpen?: (driveItemId: string) => void;
  /** The newest check of this read on file, if anyone has checked it. */
  check?: Check | null; onChecked?: () => Promise<void>;
  /** Opened from the To check tab: how many are left, and the screen opens ready to check. */
  toCheck?: number | null;
  /** Every check on file, newest per invoice: corrections made while checking teach suggestions too. */
  allChecks?: Map<string, Check>;
  /** The email it came in, when FIN-MAIL took it from the AP mailbox. */
  email?: Email | null;
}) {
  const ledgerNames: Record<string, string> = (approvalPolicy as any)?.policy?.names ?? {};
  const s = invoice.summary ?? {};
  const fields = (invoice.fields ?? {}) as Record<string, FieldValue | any>;
  const flaggedRaw = useMemo(() => flaggedFields(invoice), [invoice]);
  const confirmableRed = useMemo(() => confirmableFlags(invoice), [invoice]);
  const issues = findings(invoice);
  const checked = useMemo(() => checksView(invoice, all), [invoice, all]);
  // Corrections reviewers keep making for this vendor, offered beside the field (lib/suggest.ts).
  const suggestions = useMemo(() => new Map(suggestionsFor(invoice, all, allChecks).map((x) => [x.field, x])), [invoice, all, allChecks]);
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
    // Bill To is looked for here even beside stored boxes: an older read ran the address into it, so the pipeline never placed it.
    // A tax rate too: it is found by its percent sign, which the pipeline did not look for before.
    const found = (!hasStoredBoxes || ((k === "Inv_Bill_To" || k === "Inv_Tax_Rate") && !f?.b)) && f && typeof f === "object" && "v" in f
      ? (k === "Inv_Tax_Rate" ? locatePercent(pageWords, f.v)
        : locate(pageWords, k === "Inv_Bill_To" ? billToName(f.v, (fields.Inv_Bill_To_Address_Street as any)?.v)
          : f.by === "human" && f.was !== undefined && f.was !== null ? f.was : f.v)) : null;
    // A box drawn during a check is shown as the person's, though the check never changed the record.
    const checked = check?.boxes?.[k];
    let box: FieldBox | undefined = boxEdits[k] ?? checked ?? (f && typeof f === "object" ? f.b : undefined) ?? found ?? undefined;
    // An address part the pipeline boxed in another address (the vendor's city for the customer's)
    // is looked for again beside its own street; no box is better than one in the wrong address.
    const part = /^Inv_(.+)_Address_(City|Region|Postal_Code|Country)$/.exec(k);
    if (box && part && !boxEdits[k] && !checked && f?.bb !== "human") {
      const street = (fields[`Inv_${part[1]}_Address_Street`] as any)?.b ?? (part[1] === "Bill_To" ? (fields.Inv_Bill_To as any)?.b : undefined);
      if (street && !nearAnchor(box, street)) box = locateNear(pageWords, f?.v, street) ?? undefined;
    }
    if (!box) return [];
    const c = f && typeof f.c === "number" ? f.c : null;
    const tone: Marked["tone"] = boxEdits[k] || checked || f?.by === "human" || f?.bb === "human" || (f as any)?.ok === "human" || confirmedNow.has(k) ? "human" : flagged.has(k) ? "flagged"
      : c !== null && c < REVIEW_FLOOR ? "low" : policy.has(k) ? "policy" : "ok";
    return [{ key: k, label: label(k), box, tone }];
  }).concat(lines.flatMap((l, i): Marked[] => {
    // Lines are found from the page words here, part by part, so every invoice with words on file
    // shows its lines without being read again. A box a reviewer drew, now or kept by an earlier
    // review, replaces the one found for that part, in the reviewer's colour.
    // Each part of a line (description, quantity, unit price, amount) is its own box, picked and
    // redrawn on its own. A whole-line box from an older review stands in for the description.
    const n = (x: unknown) => (typeof x === "number" && isFinite(x) ? x : null);
    const off = lineBalances({ description: "", quantity: n(l.quantity), unit_price: n(l.unit_price), amount: n(l.amount) }) === false;
    const found = new Map(lineParts(pageWords, l).map((p) => [p.part, p.box] as const));
    const kept: Partial<Record<LinePart, FieldBox>> = l && l.bb === "human"
      ? { ...(l.b ? { description: l.b } : {}), ...(l.pb ?? {}) } : {};
    return LINE_PARTS.flatMap((part): Marked[] => {
      const key = `line:${i}:${part}`;
      const mine = boxEdits[key] ?? check?.boxes?.[key] ?? kept[part];
      const box = mine ?? found.get(part);
      return box ? [{ key, label: label(key), box, tone: mine ? "human" : off ? "flagged" : "ok" }] : [];
    });
  })), [fields, flagged, boxEdits, confirmedNow, textWords, hasStoredBoxes, lines, pageWords, policy, check]);
  const boxed = new Set(marks.map((m) => m.key));

  // A box drawn with a field selected becomes that field's box, and the words inside it its value.
  function draw(box: FieldBox) {
    if (!active) return;
    const part = /^line:(\d+):(description|quantity|unit_price|amount)$/.exec(active);
    if (part) {
      // A box drawn for one part of a line is that part's box, and the words inside it its value.
      setBoxEdits((x) => ({ ...x, [active]: box }));
      const text = wordsIn(pageWords, box);
      const i = Number(part[1]), key = part[2] as LinePart;
      if (text) {
        const value = key === "description" ? text : moneyIn(text);
        editLine(i, key, value);
        setDrawNote(`${label(active)} set from the box: “${value}”. Edit it if the words need tidying.`);
      } else {
        setDrawNote(`Box saved for ${label(active).toLowerCase()}. No words were read inside it; type the value if it is wrong.`);
      }
      inputs.current[active]?.focus();
      return;
    }
    setBoxEdits((x) => ({ ...x, [active]: box }));
    const words = wordsIn(pageWords, box);
    // An amount takes the figure out of the words around it ("$1,116.00", "Total: 1,116.00").
    const text = words && MONEY_FIELDS.has(active) ? moneyIn(words) : words;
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
  // A field as the panel shows it: an amount with its two decimals, Bill To without the address
  // an older read ran into it.
  const shown = (k: string, v: unknown): string => k === "Inv_Bill_To"
    ? billToName(v, (fields.Inv_Bill_To_Address_Street as any)?.v) : fieldText(k, v);
  // Picking the day a date was already read as is not a correction.
  // Nor is retyping an amount as it was read ("385.6" for 385.60).
  const changed = Object.keys(edits).filter((k) => edits[k] !== String(fields[k]?.v ?? "") && edits[k] !== shown(k, fields[k]?.v)
    && !(DATE_FIELDS.has(k) && edits[k] === isoOf(k))
    && !(MONEY_FIELDS.has(k) && cellNumber(edits[k]) === cellNumber(String(fields[k]?.v ?? "")))
    // A rate is the same written with its percent sign ("13%" for 13).
    && !(k === "Inv_Tax_Rate" && Number.parseFloat(edits[k].replace(/%/g, "")) === Number.parseFloat(String(fields[k]?.v ?? "").replace(/%/g, ""))));
  // Undo: a field back to how it was read, its box with it; the line items back as read; or everything.
  const undoField = (k: string) => {
    setEdits(({ [k]: _, ...rest }) => rest);
    setBoxEdits(({ [k]: _, ...rest }) => rest);
  };
  const undoLines = () => {
    setLineRows(null);
    setBoxEdits((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !k.startsWith("line:"))));
  };
  const undoAll = () => { setEdits({}); setBoxEdits({}); setLineRows(null); setConfirmedNow(new Set()); setDrawNote(null); };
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

  // Every section starts closed, so the page is calm when it opens; each header says what is
  // inside (to check, low confidence, suggestions), and picking a flag opens its section.
  useEffect(() => { setOpenGroups(new Set()); }, [invoice.drive_item_id]);
  const toggleGroup = (title: string, open: boolean) => setOpenGroups((x) => {
    const n = new Set(x); if (open) n.add(title); else n.delete(title); return n;
  });
  const groupOf = (k: string) => FIELD_GROUPS.find((g) => g.keys.includes(k))?.title;
  const settled = invoice.review_state === "approved" || invoice.review_state === "rejected";
  // a decided invoice has nothing left to check, so its field groups carry no "to check" chips
  const decided = settled || invoice.review_state === "auto_approved";
  const controls = useMemo(() => controlsView(invoice), [invoice]);
  // A settled invoice cannot be changed, but its read can still be checked.
  const locked = settled && !checking;

  // Rejecting opens a form: a reason from the list and a note are required (FIN-API refuses without them).
  const [rejecting, setRejecting] = useState<{ code?: RejectCode; note?: string } | null>(null);
  async function decide(decision: "approve" | "reject" | "save", why?: string, reason?: RejectCode) {
    if (linesChanged && parsedLines.bad.length) {
      setResult({ ok: false, text: `Line ${parsedLines.bad.map((i) => i + 1).join(", ")} has a number that is not a number. Fix it, or clear the cell.` });
      return;
    }
    setBusy(true); setResult(null);
    try {
      const corrections = Object.fromEntries(changed.map((k) => [k, edits[k]]));
      const r = await postJson<{ ok: boolean; review_state: string; moved_to: string | null; message: string }>(
        "/decide", { drive_item_id: invoice.drive_item_id, decision, corrections, boxes: boxEdits,
          note: decision === "reject" ? String(why ?? "") : [why, note].filter(Boolean).join(" — "), ...(reason ? { reason } : {}),
          ...(linesChanged ? { lines: parsedLines.lines } : {}),
          // The invoice as it was opened: FIN-API refuses the decision if someone else has acted since.
          expect: { review_state: invoice.review_state, decisions: (invoice.validation?.decisions ?? []).length },
          // Rejecting confirms only what was ticked; approving also vouches for untouched amber fields.
          confirmed: [...new Set([...confirmedNow, ...(decision === "approve" ? lowUntouched : [])])].filter((k) => !changed.includes(k)) });
      if (r.ok && decision === "save") { setEdits({}); setLineRows(null); setBoxEdits({}); }
      // A corrected vendor or PO number is looked up in NetSuite again: the invoice is read again
      // (corrections kept), and the re-read runs the NetSuite checks on what it now says.
      let nsAgain = false;
      if (r.ok && decision === "save" && changed.some((k) => k === "Inv_Vendor_Name" || k === "Inv_PO_Number")) {
        const again = await postJson<{ ok: boolean; message: string }>("/reread", { drive_item_id: invoice.drive_item_id, file_name: invoice.file_name })
          .catch(() => ({ ok: false, message: "" }));
        nsAgain = again.ok;
      }
      setResult({ ok: r.ok, text: !r.ok ? r.message || "The decision was not recorded."
        : decision === "save" ? `Corrections saved. Nothing was approved or moved; it waits in the queue for approval.${nsAgain ? " The vendor and PO are being checked in NetSuite again; refresh in a minute or two." : ""}`
        : r.review_state === "awaiting_approval" ? "Your approval is recorded. A second, different approver must approve it before it is filed."
        : `${decision === "approve" ? "Approved" : "Rejected"}${r.moved_to ? ` and filed to ${r.moved_to}` : ""}.` });
      if (r.ok && decision === "reject") setRejecting(null);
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
    [...new Set([...FIELD_GROUPS.flatMap((g) => presentKeys(g.keys)), ...changed])].forEach((k) => {
      labels[k] = changed.includes(k) ? (edits[k].trim() === "" ? null : edits[k].trim()) : 1;
    });
    setBusy(true); setResult(null);
    try {
      const r = await postJson<{ ok: boolean; message: string }>("/check", { drive_item_id: invoice.drive_item_id, file_name: invoice.file_name,
        labels, ...(linesChanged ? { lines: parsedLines.lines } : {}), ...(reboxed.length ? { boxes: boxEdits } : {}) });
      const wrong = changed.length + (linesChanged ? 1 : 0);
      setResult({ ok: r.ok, text: r.ok ? `Check saved: ${Object.keys(labels).length - changed.length} fields right${wrong ? `, ${changed.length} corrected${linesChanged ? ", line items corrected" : ""}` : ""}${reboxed.length ? `, ${reboxed.length} box${reboxed.length === 1 ? "" : "es"} kept` : ""}. Nothing was approved or moved.`
        : r.message || "The check was not saved." });
      if (r.ok) { setEdits({}); setLineRows(null); setBoxEdits({}); await onChecked?.(); }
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
          {locked ? (
            <p className="eyebrow">{String(s.document_kind ?? "invoice").replace(/_/g, " ")}</p>
          ) : (
            // The kind decides whether there is anything to pay; a person's choice is kept like any correction.
            <select className="eyebrow kind-pick" aria-label="Document kind" disabled={busy}
              value={edits[KIND_FIELD] ?? String(s.document_kind ?? "invoice")}
              onChange={(e) => {
                const k = e.target.value;
                setEdits(({ [KIND_FIELD]: _, ...rest }) => (k === String(s.document_kind ?? "invoice") ? rest : { ...rest, [KIND_FIELD]: k }));
              }}>
              {DOCUMENT_KINDS.map((k) => <option key={k} value={k}>{k.replace(/_/g, " ")}</option>)}
            </select>
          )}
          <h1>{s.vendor_name ?? invoice.file_name}</h1>
          <p className="muted">
            {s.invoice_number ? `#${s.invoice_number} · ` : ""}{money(s.total, s.currency)}
            {s.invoice_date ? ` · dated ${s.invoice_date}` : ""}{s.due_date ? ` · due ${s.due_date}` : ""}
          </p>
          {email && (
            <p className="muted small">
              Came by email from {email.from_name ? `${email.from_name} <${email.from_address}>` : email.from_address}
              {email.subject ? `: “${email.subject}”` : ""}
            </p>
          )}
        </div>
        <span className={`state ${invoice.review_state ?? ""}`}>{stateLabel(invoice)}</span>
      </div>

      <div className="split">
        <section className="pdf" aria-label="Invoice as received">
          <div className="pdf-bar">
            <span className="muted small">{invoice.file_name}</span>
            {marks.length > 0
              ? <span className="small toggle"><label className="toggle"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show where every field was read</label>
                <Help title="Reading the page against what was read">
                  <p>Each box on the page is where a value was read from. Click a box to jump to its field, or a field to see its box.</p>
                  <ul>
                    <li><strong>Blue</strong>: read with confidence.</li>
                    <li><strong>Amber</strong>: the read is in doubt. Check it against the page and press Confirm if it is right.</li>
                    <li><strong>Red</strong>: the value failed a check (for example the totals do not add up).</li>
                    <li><strong>Purple</strong>: the value is right but holds the invoice, such as an amount over the limit.</li>
                    <li><strong>Green</strong>: a person corrected or confirmed it.</li>
                  </ul>
                  <p>To fix a value, select its field, then click the right words on the page or drag a box around them. Nothing is kept until you press Save corrections only, or approve or reject.</p>
                </Help></span>
              : pdfBytes && !hasStoredBoxes && textWords === null ? <span className="muted small">Finding the fields on the page…</span>
              : pdfBytes && <span className="muted small">No field positions: this PDF is a scan read before positions were kept.</span>}
          </div>
          {pdfBytes && !locked && (
            <p className={`draw-hint small ${active ? "on" : ""}`}>
              {active
                ? pageWords && (textCount === null || textCount > 0)
                  ? <>Click the words for <strong>{label(active)}</strong> on the page (hold Alt / Option for one word), or drag a box around them if the outline is wrong or the value runs over more than one line.</>
                  : <>Drag on the page to mark where <strong>{label(active)}</strong> is printed.</>
                : "Select a field, then click its value on the page, or drag a box around it."}
            </p>
          )}
          {drawNote && <p className="muted small">{drawNote}</p>}
          <div className="pdf-scroll">
            {pdfBytes ? <DocView bytes={pdfBytes} marks={marks} active={active} onPick={pick} showAll={showAll}
                onTextLayer={words ? undefined : setTextWords} words={pageWords}
                onDraw={active && !locked && !busy ? draw : undefined} />
              : <div className="pdf-empty">{pdfError ?? "Loading the PDF…"}</div>}
          </div>
          {invoice.ledger?.note && <p className="muted small">{readableLedgerNote(invoice.ledger.note, ledgerNames)}</p>}
        </section>

        <section className="facts" aria-label="What was read">
          {issues.length > 0 && invoice.review_state !== "approved" && (
            <div className="issues">
              {issues.map((f, i) => (
                <div key={i} className={`issue ${MONEY_FINDINGS.has(f.code ?? "") ? "red" : "amber"}`}>
                  <strong>{codeTitle(f.code)}</strong> {f.message}
                </div>
              ))}
            </div>
          )}
          {/* once approved, a finding is what a person already decided past, not a current warning */}
          {issues.length > 0 && invoice.review_state === "approved" && (
            <details className="warnings">
              <summary>Held for {issues.length === 1 ? "1 finding" : `${issues.length} findings`} before it was approved</summary>
              <ul>{issues.map((f, i) => <li key={i}><strong>{codeTitle(f.code)}</strong> {f.message}</li>)}</ul>
            </details>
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
              {!settled && (invoice.validation?.errors ?? []).some((e) => e.code === "DUPLICATE_INVOICE" || e.code === "POSSIBLE_DUPLICATE") && (
                <button type="button" className="ghost" disabled={busy}
                  onClick={() => setRejecting({ code: "duplicate", note: `Duplicate of ${matches[0].file_name}` })}>Reject as a duplicate</button>
              )}
            </div>
          )}
          {!settled && (invoice.validation?.errors ?? []).some((e) => e.code === "SEVERAL_DOCUMENTS") && (invoice.validation?.split?.length ?? 0) > 1 && (
            <SplitPanel inv={invoice} onSplit={onDecided} />
          )}
          {invoice.validation?.netsuite && <NetsuitePanel ns={invoice.validation.netsuite} inv={invoice} onPosted={onDecided} />}
          {warnings.length > 0 && (
            <details className="warnings">
              <summary>{warnings.length} note{warnings.length === 1 ? "" : "s"} that did not stop it</summary>
              <ul>{warnings.map((w, i) => <li key={i}>{noteText(w, lines.length, words?.line_items?.length ?? 0)}</li>)}</ul>
            </details>
          )}
          <WhatWasChecked view={checked} openByDefault={false} />

          {FIELD_GROUPS.map((g) => {
            // Every field of a section, the empty ones too, so one the read missed can be filled in.
            // Bill and Amounts always show in full; another section once any of its fields was read.
            const read = presentKeys(g.keys);
            if (!read.length && !ALWAYS_SHOWN.has(g.title)) return null;
            const keys = g.keys;
            const amber = keys.filter((k) => isLow(k) && !confirmedNow.has(k)).length;
            const red = keys.filter((k) => flagged.has(k)).length;
            const sugg = keys.filter((k) => suggestions.has(k)).length;
            const fieldRow = (k: string) => {
                  const f = (read.includes(k) ? fields[k] : { v: null, c: null }) as FieldValue & { ok?: string };
                  const empty = !read.includes(k);
                  const c = typeof f.c === "number" ? f.c : null;
                  const ticked = confirmedNow.has(k);
                  const low = isLow(k) && !ticked;
                  const value = edits[k] ?? shown(k, f.v);
                  return (
                    <label key={k} className={`field ${flagged.has(k) ? "flagged" : ""} ${policy.has(k) ? "policy" : ""} ${low ? "low" : ""} ${ticked ? "confirmed" : ""} ${active === k ? "active" : ""}`}>
                      <span className="field-label">{shortLabel(k)}
                        {c !== null && f.by !== "human" && f.ok !== "human" && <span className="conf">{Math.round(c * 100)}%</span>}
                        {f.by === "human" && <span className="conf human">corrected</span>}
                        {f.ok === "human" && f.by !== "human" && <span className="conf human">confirmed</span>}
                        {empty ? <span className="conf none">not read</span>
                          : !boxed.has(k) && pdfBytes && marks.length > 0 && <span className="conf none">not found on the page</span>}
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
                      {f.by === "human" && f.was !== undefined && <small className="muted">was {fieldText(k, f.was ?? "empty")}</small>}
                      {(() => {
                        const sg = suggestions.get(k);
                        if (!sg || locked || busy || edits[k] !== undefined) return null;
                        return (
                          <small className="suggest" title={`Changed on: ${sg.files.join(", ")}`}>
                            Changed to “{sg.to}” on {sg.times} earlier invoices from this vendor
                            {sg.lastAt ? `, last on ${longDate(sg.lastAt.slice(0, 10))}` : ""}{sg.against ? ` (kept as read on ${sg.against})` : ""}.{" "}
                            <button type="button" className="link small" onClick={(e) => { e.preventDefault(); setEdits((x) => ({ ...x, [k]: sg.to })); }}>
                              Use it</button>
                          </small>
                        );
                      })()}
                      {(changed.includes(k) || boxEdits[k]) && !locked && !busy && (
                        <button type="button" className="link small undo" title="Put this field back as it was read"
                          onClick={(e) => { e.preventDefault(); undoField(k); }}>↺ Undo</button>
                      )}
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
            };
            // Fields the read left empty are offered under "More fields", not listed on every invoice.
            const shownKeys = keys.filter((k) => read.includes(k) || changed.includes(k) || !!boxEdits[k] || active === k);
            const moreKeys = keys.filter((k) => !shownKeys.includes(k));
            return (
              <details className="group" key={g.title} open={openGroups.has(g.title)}
                onToggle={(e) => toggleGroup(g.title, (e.currentTarget as HTMLDetailsElement).open)}>
                <summary><h3>{g.title}</h3>
                  {red > 0 && !decided && <span className="conf flag">{red} to check</span>}
                  {amber > 0 && !decided && <span className="conf lowc">{amber} low confidence</span>}
                  {sugg > 0 && <span className="conf human">{sugg} suggested</span>}
                </summary>
                {shownKeys.map(fieldRow)}
                {moreKeys.length > 0 && !locked && (
                  <details className="more-fields">
                    <summary className="small">More fields ({moreKeys.length}) the read did not find</summary>
                    {moreKeys.map(fieldRow)}
                  </details>
                )}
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
              <summary><h3>Line items</h3><span className="muted small">{Math.max(rows.length, words?.line_items?.length ?? 0)}</span>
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
                        <tr key={i} className={`${off ? "bad" : ""} ${active?.startsWith(`line:${i}:`) ? "active" : ""}`.trim()}>
                          {editable ? <>
                            {LINE_PARTS.map((part) => {
                              const key = `line:${i}:${part}`;
                              return (
                                <td key={part} className={`${part === "description" ? "" : "num"} ${active === key ? "part-active" : ""}`.trim()}>
                                  <input className={`cell ${part === "description" ? "" : "num"}`.trim()} value={r[part]} aria-label={label(key)}
                                    title={part === "description" ? r.description : undefined}
                                    ref={(el) => { inputs.current[key] = el; }} onFocus={() => setActive(key)}
                                    onChange={(e) => editLine(i, part, e.target.value)} />
                                </td>
                              );
                            })}
                            <td><button type="button" className="link small" title="Remove this line" onClick={() => removeLine(i)}>×</button></td>
                          </> : <>
                            <td className={active === `line:${i}:description` ? "part-active" : ""} onClick={() => setActive(`line:${i}:description`)}>{l.description}</td>
                            <td className={`num ${active === `line:${i}:quantity` ? "part-active" : ""}`} onClick={() => setActive(`line:${i}:quantity`)}>{l.quantity ?? "—"}</td>
                            <td className={`num ${active === `line:${i}:unit_price` ? "part-active" : ""}`} onClick={() => setActive(`line:${i}:unit_price`)}>{money(l.unit_price, s.currency)}</td>
                            <td className={`num ${active === `line:${i}:amount` ? "part-active" : ""}`} onClick={() => setActive(`line:${i}:amount`)}>{money(l.amount, s.currency)}</td>
                          </>}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="small lines-foot">
                {editable && <button type="button" className="link small" onClick={addLine}>+ Add a line</button>}
                {editable && (linesChanged || reboxed.some((k) => k.startsWith("line:"))) && (
                  <button type="button" className="link small undo" onClick={undoLines}>↺ Undo line changes</button>
                )}
                <span className={adds === false ? "conf flag" : adds ? "conf human" : "muted"}>
                  Lines add up to {money(sum, s.currency)}{against ? `; ${against.name} ${money(against.n, s.currency)}` : ""}{adds ? " ✓" : ""}
                </span>
              </p>
              {(words?.line_items?.length ?? 0) > rows.length && (
                <details className="all-lines">
                  <summary className="small">All {words!.line_items!.length} lines on the invoice (only the first {rows.length} are kept on the record; every line was checked)</summary>
                  <div className="table-wrap">
                    <table className="lines">
                      <thead><tr><th>Description</th><th className="num">Qty</th><th className="num">Unit</th><th className="num">Amount</th></tr></thead>
                      <tbody>
                        {words!.line_items!.map((l, i) => (
                          <tr key={i}>
                            <td>{l.description}</td>
                            <td className="num">{l.quantity ?? "—"}</td>
                            <td className="num">{money(l.unit_price, s.currency)}</td>
                            <td className="num">{money(l.amount, s.currency)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              )}
            </details>
            );
          })()}

          {decisions.length > 0 && (
            <details className="group">
              <summary><h3>History</h3><span className="muted small">{decisions.length}</span></summary>
              <ul className="history">
                {decisions.map((d, i) => (
                  <li key={i}><strong>{describeDecision(d as any)}</strong> by {ledgerNames[d.by] || d.by}{(d as any).role ? ` (${(d as any).role})` : ""} · {new Date(d.at).toLocaleString()}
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
              {(changed.length > 0 || reboxed.length > 0 || linesChanged) && (
                <button type="button" className="ghost" disabled={busy} onClick={undoAll}>↺ Undo all changes</button>
              )}
              <button className="ghost" disabled={busy} onClick={() => { setChecking(false); undoAll(); setResult(null); }}>Stop checking</button>
            </div>
          </div>
          ) : (
          <div className="decide">
            {check && <p className="small checked-line">Read checked by {check.checked_by} on {new Date(check.checked_at).toLocaleDateString()}:{" "}
              {Object.values(check.labels).filter((v) => v !== 1).length} field{Object.values(check.labels).filter((v) => v !== 1).length === 1 ? "" : "s"} corrected{check.lines ? ", line items corrected" : ""}.</p>}
            <button className="ghost" disabled={busy} onClick={() => { setChecking(true); setEdits({}); setLineRows(null); setResult(null); }}>
              {check ? "Check the read again" : "Check the read"}</button>
            {settled ? (
              <>
                <h3>Decision</h3>
                <p className="decide-note">This invoice was <strong>{invoice.review_state}</strong>. A decision is final: it cannot be changed here.
                  {invoice.review_state === "rejected"
                    ? " The PDF is in the Exceptions folder. If it was rejected by mistake, put the PDF back in the New Invoices folder: it is read again and held as a duplicate of this one, for a reviewer to decide."
                    : " The PDF is in the Processed folder."}</p>
                {result && <div className={`banner ${result.ok ? "ok" : "error"}`}>{result.text}</div>}
                {invoice.review_state === "rejected" && <RejectionPanel invoice={invoice} policy={approvalPolicy} onResolved={onDecided} />}
              </>
            ) : (
              <>
            <h3>Decide</h3>
            {(changed.length > 0 || reboxed.length > 0 || linesChanged) && <p className="muted small">
              {[changed.length > 0 && `${changed.length} field${changed.length === 1 ? "" : "s"} corrected`,
                reboxed.length > 0 && `${reboxed.length} box${reboxed.length === 1 ? "" : "es"} redrawn`,
                linesChanged && "line items corrected"].filter(Boolean).join(", ")}
              ; only these are sent, the old values and boxes are kept, and the next invoice from this vendor is read with them in mind.</p>}
            {lowUntouched.length > 0 && <p className="muted small">
              Approving also confirms {lowUntouched.length === 1 ? "the low-confidence field" : `the ${lowUntouched.length} low-confidence fields`} you left as read
              ({lowUntouched.map(label).join(", ")}). Correct any that are wrong first.</p>}
            <Controls invoice={invoice} busy={busy} onRecorded={onDecided} />
            <label className="field">
              <span className="field-label">Note</span>
              <input value={note} onChange={(e) => setNote(e.target.value)}
                placeholder={controls.needsReason.length ? "Needed to approve: why you are approving past what was found" : "Optional: what you checked, or why you are rejecting it"} />
            </label>
            {result && <div className={`banner ${result.ok ? "ok" : "error"}`}>{result.text}</div>}
            <div className="actions">
              {(changed.length > 0 || reboxed.length > 0 || linesChanged || confirmedNow.size > 0) && (
                <button type="button" className="ghost" disabled={busy} onClick={undoAll}>↺ Undo all changes</button>
              )}
              {(changed.length > 0 || reboxed.length > 0 || linesChanged || confirmedNow.size > 0) && (
                <button type="button" className="ghost" disabled={busy} onClick={() => void decide("save")}>Save corrections only</button>
              )}
              <button className="primary" disabled={busy} onClick={() => void decide("approve")}>
                {busy ? "Recording…" : s.payable === false ? "Approve to file" : "Approve for payment"}
              </button>
              {!rejecting && <button className="ghost" disabled={busy} onClick={() => setRejecting({})}>Reject…</button>}
            </div>
            {rejecting && <RejectForm busy={busy} policy={approvalPolicy} initial={rejecting} onCancel={() => setRejecting(null)}
              onReject={(code, why) => void decide("reject", why, code)} />}
            <div className="decide-note">
              <strong>Approve</strong> records your decision. Once every approval it needs is in, the PDF moves to Processed
              and, when the invoice has a NetSuite PO, the vendor bill is made in NetSuite from that PO.
              Whoever changes who is paid or how much cannot approve; save those corrections for someone else to approve.
              <br /><strong>Reject</strong> means this invoice will not be paid:
              <ul>
                <li>the PDF moves to the Exceptions folder;</li>
                <li>you choose why and say what is wrong; your name, the time, the reason and your note go in the audit log;</li>
                <li>it goes to the person who handles that reason (set on the Approval policy page) and stays open until they resolve it;</li>
                <li>for most reasons the agent drafts the follow-up (to the vendor, or an internal task); nothing is sent until a person sends it;</li>
                <li>it is final. To process it again, put the PDF back in the New Invoices folder; it comes back held as a duplicate of the rejected one.</li>
              </ul>
              Nothing is paid from this app: NetSuite pays the bill as it pays any other.
            </div>
              </>
            )}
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
    case "awaiting_approval": return "Awaiting a second approval";
    case "approved": return "Approved by a reviewer";
    case "rejected": return "Rejected";
    case "auto_approved": return inv.summary?.payable === false ? "Filed automatically" : "Approved automatically";
    default: return inv.review_state ?? "—";
  }
}

const TITLES: Record<string, string> = {
  NOT_A_BILL: "Not a bill.", SEVERAL_DOCUMENTS: "Several documents in one PDF.", DUPLICATE_INVOICE: "Duplicate.", ALREADY_PAID: "Already paid.", BANK_DETAILS_CHANGED: "Bank details changed.",
  VENDOR_IS_CUSTOMER: "Vendor looks wrong.", BILLED_TO_OTHER_COMPANY: "Addressed to another company.", POSSIBLE_DUPLICATE: "Possible duplicate.", DOES_NOT_ADD_UP: "Doesn't add up.", SUSPECTED_MISREAD: "Possible misread.",
  OVER_APPROVAL_LIMIT: "Over the approval limit.", DUE_DATE_IMPLAUSIBLE: "Due date looks wrong.", DUE_BEFORE_INVOICE: "Due date looks wrong.",
  TAX_RATE_MISMATCH: "Tax doesn't match its rate.", MISSING_REQUIRED: "Missing.", BAD_DATE: "Unreadable date.",
  IBAN_CHECKSUM: "IBAN fails its check.", ROUTING_CHECKSUM: "Routing number fails its check.", VAT_CHECKSUM: "VAT number fails its check.",
};
function codeTitle(code?: string): string { return TITLES[code ?? ""] ?? ""; }

/**
 * What the pipeline checked and how each came out, with the figures behind it. Open by default
 * on an invoice with nothing held, where it is the reason to trust it; closed when findings
 * above already say what to look at. A check that did not run is never shown as passed.
 */
function WhatWasChecked({ view, openByDefault }: { view: ReturnType<typeof checksView>; openByDefault: boolean }) {
  const counts = { passed: 0, noted: 0, held: 0 };
  for (const r of view.rows) counts[r.status]++;
  if (!view.recorded && !view.rows.length) {
    return <p className="muted small checks-none">Read before the pipeline recorded which checks it ran, so only what failed is known.</p>;
  }
  const parts = [counts.passed && `${counts.passed} passed`, counts.noted && `${counts.noted} with a note`, counts.held && `${counts.held} held it`].filter(Boolean);
  return (
    <details className="checks-run" open={openByDefault}>
      <summary>What was checked: {parts.join(", ")}</summary>
      {!view.recorded && <p className="muted small">Read before the pipeline recorded its checks; only the check against what is on file can be shown.</p>}
      <ul>
        {view.rows.map((r) => (
          <li key={r.id} className={`check ${r.status}`}>
            <span className="check-mark" aria-label={r.status}>{r.status === "passed" ? "✓" : r.status === "noted" ? "!" : "✕"}</span>
            <span><strong>{r.title}</strong>{r.detail && <> {r.detail}</>}</span>
          </li>
        ))}
      </ul>
      {view.notRun.length > 0 && (
        <p className="muted small">Not checked on this invoice: {view.notRun.map((n) => `${n.title.toLowerCase()} (${n.why})`).join("; ")}.</p>
      )}
    </details>
  );
}

/**
 * The payment controls on an open invoice: approvals so far, who may not approve, and the bank
 * call-back. FIN-API enforces all of it; this says what is needed before anyone presses a button.
 */
function Controls({ invoice, busy, onRecorded }: { invoice: Invoice; busy: boolean; onRecorded: () => Promise<void> }) {
  const c = controlsView(invoice);
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState("");
  const [contact, setContact] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [state, setState] = useState<{ busy?: boolean; ok?: boolean; text?: string }>({});
  async function record() {
    setState({ busy: true });
    try {
      const r = await postJson<{ ok: boolean; message: string }>("/decide", { drive_item_id: invoice.drive_item_id, decision: "verify_bank",
        verification: { method: "call-back", phone: phone.trim(), contact: contact.trim(), confirmed: true },
        expect: { review_state: invoice.review_state, decisions: (invoice.validation?.decisions ?? []).length } });
      setState({ ok: r.ok, text: r.ok ? "Call-back recorded. Someone other than you must approve the invoice." : r.message });
      if (r.ok) { setOpen(false); await onRecorded(); }
    } catch (e) { setState({ ok: false, text: (e as Error).message }); }
  }
  if (!c.approvals.length && !c.bankHold && !c.correctedPayment.length) return null;
  return (
    <div className="controls small">
      {c.approvals.length > 0 && <p>Approved so far by {c.approvals.map((a) => `${a.by}${a.role ? ` (${ROLE_NAME[a.role] ?? a.role})` : ""}`).join(", ")}; a second, different approver is needed.</p>}
      {c.correctedPayment.length > 0 && <p className="muted">Changed who is paid or how much, so may not approve: {c.correctedPayment.join(", ")}.</p>}
      {c.bankHold && (c.callBack
        ? <p>Bank details confirmed by call-back: {describeDecision(c.callBack)} by {c.callBack.by}{c.callBack.at ? `, ${new Date(c.callBack.at).toLocaleString()}` : ""}.</p>
        : <>
            <p><strong>New or changed bank details.</strong> Before anyone approves, someone who will not approve it calls the vendor back on a
              number already held for them (never one printed on the invoice or in the email it came with) and records the call here.</p>
            {!open ? <button type="button" className="ghost" disabled={busy} onClick={() => setOpen(true)}>Record a call-back</button> : (
              <form className="callback" onSubmit={(e) => { e.preventDefault(); void record(); }}>
                <label className="field"><span className="field-label">Number called</span>
                  <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="From the vendor record or an earlier contract" /></label>
                <label className="field"><span className="field-label">Who confirmed</span>
                  <input value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Name and role at the vendor" /></label>
                <label className="check-line"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                  They confirmed these bank details: {String(invoice.summary?.bank_ref ?? "")}</label>
                <div className="actions">
                  <button type="submit" className="primary" disabled={state.busy || !confirmed || phone.replace(/\D/g, "").length < 6 || !contact.trim()}>
                    {state.busy ? "Recording…" : "Record the call-back"}</button>
                  <button type="button" className="ghost" onClick={() => setOpen(false)} disabled={state.busy}>Cancel</button>
                </div>
              </form>
            )}
          </>)}
      {state.text && <div className={`banner ${state.ok ? "ok" : "error"}`}>{state.text}</div>}
    </div>
  );
}

/**
 * What NetSuite held when the invoice was read: the vendor record and the purchase order with
 * its lines, beside what the invoice asks for. The checks themselves are findings above; this
 * is the evidence a reviewer compares against.
 */
/**
 * A PDF holding several invoices: the page ranges FIN-P found, which the reviewer can change, and
 * one button that sends each part to New Invoices to be read on its own and closes this one.
 */
function SplitPanel({ inv, onSplit }: { inv: Invoice; onSplit: () => Promise<void> }) {
  const found = inv.validation?.split ?? [];
  const pageCount = found.length ? found[found.length - 1].to : 0;
  // Where each part starts; the first always starts at page 1 and each runs to the next start.
  const [starts, setStarts] = useState<string>(found.map((d) => d.from).join(", "));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const parsed = starts.split(/[\s,]+/).filter(Boolean).map(Number);
  const valid = parsed.length >= 2 && parsed[0] === 1 && parsed.every((n, i) => Number.isInteger(n) && n >= 1 && n <= pageCount && (i === 0 || n > parsed[i - 1]));
  const parts = valid ? parsed.map((from, i) => ({ from, to: i + 1 < parsed.length ? parsed[i + 1] - 1 : pageCount })) : [];
  const numberAt = (from: number) => found.find((d) => d.from === from)?.number ?? null;
  async function split() {
    setBusy(true); setMsg(null);
    try {
      const r = await postJson<{ ok: boolean; message: string; names: string[] }>("/split", {
        drive_item_id: inv.drive_item_id, parts,
        expect: { review_state: inv.review_state, decisions: (inv.validation?.decisions ?? []).length },
      });
      setMsg({ ok: !!r.ok, text: r.message });
      if (r.ok) await onSplit();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel split-panel" aria-label="Split this PDF">
      <h4>This PDF holds {found.length} documents</h4>
      <p className="small">Each must be read, checked and paid on its own. Split it: each part goes to New Invoices and comes back
        into the queue as its own invoice, and this one is closed as split.</p>
      <label className="small">Each part starts on page{" "}
        <input value={starts} onChange={(e) => setStarts(e.target.value)} aria-label="The page each part starts on" style={{ width: "10em" }} />
        <span className="muted"> of {pageCount}</span>
      </label>
      {valid ? (
        <ul className="small">
          {parts.map((p, i) => (
            <li key={i}>Part {i + 1}: {p.from === p.to ? `page ${p.from}` : `pages ${p.from}–${p.to}`}{numberAt(p.from) ? ` (${numberAt(p.from)})` : ""}</li>
          ))}
        </ul>
      ) : <p className="small bad">List the first page of each part, starting with 1, for example 1, 2, 5.</p>}
      <button type="button" className="primary" disabled={busy || !valid} onClick={() => void split()}>
        {busy ? "Splitting…" : `Split into ${parts.length || found.length} invoices`}
      </button>
      {msg && <p className={`small ${msg.ok ? "good" : "bad"}`} role="status">{msg.text}</p>}
    </section>
  );
}

function NetsuitePanel({ ns, inv, onPosted }: { ns: NonNullable<NonNullable<Invoice["validation"]>["netsuite"]>; inv: Invoice; onPosted: () => Promise<void> }) {
  const [posting, setPosting] = useState(false);
  const [postMsg, setPostMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const bill = ns.bill ?? null;
  // FIN-P bills an invoice it approves automatically too (FIN-NSB), so show that bill as well; filed documents have nothing to bill
  const approved = inv.review_state === "approved" || (inv.review_state === "auto_approved" && inv.summary?.payable !== false);
  async function postAgain() {
    setPosting(true); setPostMsg(null);
    try {
      const r = await postJson<{ ok: boolean; message: string }>("/netsuite-bill", { drive_item_id: inv.drive_item_id });
      // FIN-API answers at once and makes the bill after replying (it takes longer than the app may wait),
      // so look again once it has had time to land.
      setPostMsg({ ok: !!r.ok, text: r.ok ? (r.message || "Making the bill in NetSuite") : (r.message || "NetSuite did not make the bill") });
      await onPosted();
      if (r.ok) setTimeout(() => void onPosted(), 45_000);
    } catch (e: any) {
      setPostMsg({ ok: false, text: String(e?.message ?? e) });
    } finally { setPosting(false); }
  }
  const s: any = inv.summary ?? {};
  const f: any = inv.fields ?? {};
  const net = typeof f.Inv_Subtotal?.v === "number" ? f.Inv_Subtotal.v : s.total;
  const po = ns.po;
  return (
    <div className="matches netsuite">
      <h3>In NetSuite</h3>
      <p className="small">
        <strong>Vendor:</strong>{" "}
        {ns.vendor
          ? <>{ns.vendor.name} <span className="muted">· id {ns.vendor.id}{ns.vendor.currency ? ` · ${ns.vendor.currency}` : ""}{ns.vendor.terms ? ` · ${ns.vendor.terms}` : ""}{ns.vendor.inactive ? " · inactive" : ""}</span></>
          : <span className="bad">not found</span>}
      </p>
      {ns.po_number && !po && <p className="small"><strong>PO {ns.po_number}:</strong> <span className="bad">not found</span></p>}
      {po && (
        <>
          <p className="small">
            {/* ns.po is saved when the invoice is checked, so once a bill exists its status and billed figures predate that bill */}
            <strong>PO {po.number}</strong> <span className="muted">· {approved && bill?.id ? "as checked, before this bill" : po.status} · {po.vendor ?? "—"}</span><br />
            {money(po.total, po.currency)} ordered · {money(po.billed, po.currency)} billed · <strong>{money(po.remaining, po.currency)} left</strong>
            {typeof net === "number" && <> · this invoice {money(net, s.currency)} net</>}
          </p>
          <table className="queue">
            <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Rate</th><th className="num">Amount</th><th className="num">Billed</th></tr></thead>
            <tbody>
              {po.lines.map(([item, memo, qty, rate, amount, billed], i) => (
                <tr key={i}>
                  <td>{item || "—"}{memo && <small className="file">{memo}</small>}</td>
                  <td className="num">{qty ?? "—"}</td>
                  <td className="num">{rate === null ? "—" : money(rate, po.currency)}</td>
                  <td className="num">{money(amount, po.currency)}</td>
                  <td className="num">{billed ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {po.lines_total > po.lines.length && <p className="muted small">First {po.lines.length} of {po.lines_total} lines.</p>}
          {po.also && <p className="muted small">More than one NetSuite PO has this number; the first is shown.</p>}
        </>
      )}
      {approved && (
        <div className="ns-bill">
          {bill?.id ? (
            <p className="small"><strong>Vendor bill:</strong>{" "}
              <a href={netsuiteBillUrl(bill.id)} target="_blank" rel="noreferrer">{bill.number || `bill ${bill.id}`}</a>
              <span className="muted">{bill.ref ? ` · ${bill.ref}` : ""}{bill.status ? ` · ${bill.status}` : ""}
                {typeof bill.total === "number" ? ` · ${money(bill.total, po?.currency ?? s.currency)}` : ""}{bill.at ? ` · made ${new Date(bill.at).toLocaleString()}` : ""}</span>
              {bill.paid ? <span className="good">{` · paid${bill.paid_at ? ` (seen ${new Date(bill.paid_at).toLocaleDateString()})` : ""}`}</span> : null}
              {bill.missing ? <span className="bad"> · no longer in NetSuite</span> : null}
              {bill.checked_at ? <span className="muted">{` · checked ${new Date(bill.checked_at).toLocaleString()}`}</span> : null}</p>
          ) : (
            <>
              <p className="small"><strong>Vendor bill:</strong>{" "}
                <span className="bad">{bill?.error ? (bill.skipped ? bill.error : `not made. ${bill.error}`) : "not made yet"}</span></p>
              {po && !bill?.skipped && (
                <div className="actions">
                  <button className="ghost" disabled={posting} onClick={() => void postAgain()}>{posting ? "Asking NetSuite…" : "Post to NetSuite"}</button>
                </div>
              )}
            </>
          )}
          {postMsg && <div className={`banner ${postMsg.ok ? "ok" : "error"}`}>{postMsg.text}</div>}
        </div>
      )}
    </div>
  );
}

// The reader's note about long invoices names the 40 lines it kept, but the record can keep fewer
// (the data-table cell is capped too), so the note is restated from what the page actually holds.
function noteText(w: { field?: string; message?: string }, kept: number, total: number): string {
  if (w.field !== "line_items" || !/lines on the invoice/.test(w.message ?? "")) return w.message ?? "";
  const n = Math.max(total, Number(((w.message ?? "").match(/^(\d+)/) || [])[1]) || 0);
  return total > kept ? `${n} lines on the invoice, all listed under Line items. All were checked.`
    : `${n} lines on the invoice; ${kept} are kept on the record. All were checked.`;
}
