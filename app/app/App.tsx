import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getJson, postJson, SignInError } from "./api";
import Detail from "./Detail";
import Metrics from "./Metrics";
import Policy, { loadPolicy, ROLE_NAME, type PolicyView } from "./Policy";
import Fields, { loadFields, type FieldsView } from "./Fields";
import Rules from "./Rules";
import Emails, { loadEmails, type Email } from "./Emails";
import Assistant from "./Assistant";
import Help from "./Help";
import Tour, { markShownThisVisit, setTourOff, shownThisVisit, tourOff } from "./Tour";
import { BarChart3, Compass, Inbox, CircleX, Mail, ListChecks, Moon, PanelLeft, RefreshCw, ShieldCheck, SlidersHorizontal, Sun, Upload, UserRound } from "lucide-react";
import { latestChecks, type Check } from "@project/lib/checks";
import { rejectionsFor } from "@project/lib/rejections";
import {
  applyFieldSettings, bucketOf, confidenceLine, heldForConfidence, isWithdrawn, money, openByCurrency, stats, whyLine,
  type Bucket, type InFlight, type Invoice,
} from "@project/lib/review";

// Accounts payable review. The queue leads with what needs a person and why; everything the
// pipeline settled on its own is one click away but quiet.

type ListResponse = { ok: boolean; message: string; generated_at: string; invoices: Invoice[]; in_flight: InFlight[] };

type Tab = Bucket | "all" | "low_confidence" | "to_check" | "rejections";
const TABS: Array<{ key: Tab; label: string }> = [
  { key: "needs_review", label: "Needs review" },
  // Read cleanly and held only for the amount: a spend to approve, nothing to check.
  { key: "needs_approval", label: "Needs approval" },
  // Within Needs review: the ones held because the read itself is in doubt.
  { key: "low_confidence", label: "Low confidence" },
  { key: "approved", label: "Approved" },
  { key: "filed", label: "Filed receipts" },
  { key: "rejected", label: "Rejected" },
  // Open rejections the signed-in person handles (every open one, for an admin), oldest first.
  { key: "rejections", label: "Rejections to resolve" },
  { key: "all", label: "Everything" },
  // Not a queue of work the pipeline needs: every invoice nobody has checked the read of yet.
  { key: "to_check", label: "To check" },
];

function when(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "—" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Someone who can open the app but holds none of its Helix roles: every other route refuses them
 * (functions/_shared/access.ts), so say why and how to get one instead.
 */
export default function App() {
  const [me, setMe] = useState<{ user_id: string; name: string; roles: string[] } | null>(null);
  const [meError, setMeError] = useState("");
  useEffect(() => {
    void getJson<{ user_id: string; name: string; roles: string[] }>("/me").then(setMe).catch((e) => setMeError((e as Error).message));
  }, []);
  if (meError) return <main className="no-role"><h1>Invoice review</h1><p role="alert">{meError}</p></main>;
  if (!me) return <main className="no-role"><p className="muted">Loading…</p></main>;
  if (!me.roles.length) {
    return (
      <main className="no-role">
        <h1>Invoice review</h1>
        <p>{me.name ? `${me.name}, you` : "You"} don't have a role in this app yet.</p>
        <p>An admin gives you one on the app's <strong>Access Control</strong> tab in Helix: AP user, Manager, Rules editor or Admin.
          It applies as soon as they save it; then reload this page.</p>
        <p className="muted small">Your user id, if they ask for it: <code>{me.user_id || "unknown"}</code></p>
      </main>
    );
  }
  return <Workspace />;
}

function Workspace() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? "dark");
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
  type Page = "queue" | "metrics" | "policy" | "fields" | "rules" | "emails";
  const [page, setPage] = useState<Page>("queue");
  const showMetrics = page === "metrics", showPolicy = page === "policy", showFields = page === "fields", showRules = page === "rules", showEmails = page === "emails";
  // The emails FIN-MAIL handled: the sidebar badge counts those waiting for a person, and an
  // invoice that came by email shows who sent it.
  const [emails, setEmails] = useState<Email[]>([]);
  useEffect(() => { void loadEmails().then((r) => setEmails(r.emails)); }, []);
  const emailToCheck = emails.filter((e) => e.route === "check").length;
  const emailFor = useMemo(() => {
    const m = new Map<string, Email>();
    for (const e of emails) for (const f of e.files) if (f.ok && f.drive_item_id) m.set(f.drive_item_id, e);
    return m;
  }, [emails]);
  // The sidebar: open on a wide screen, remembered; on a narrow one it slides over the page.
  const narrow = () => window.matchMedia("(max-width: 900px)").matches;
  const [navOpen, setNavOpen] = useState(() => {
    if (narrow()) return false;
    try { return localStorage.getItem("finance_nav") !== "closed"; } catch { return true; }
  });
  function toggleNav() {
    const next = !navOpen;
    setNavOpen(next);
    if (!narrow()) { try { localStorage.setItem("finance_nav", next ? "open" : "closed"); } catch { /* storage blocked */ } }
  }
  const go = (p: Page) => { setOpenId(null); setPage(p); if (narrow()) setNavOpen(false); };
  // A new screen starts at its top: opening an invoice from far down the queue used to open it
  // part-way down, under the queue's scroll offset, and going back did the same in reverse.
  useEffect(() => { window.scrollTo(0, 0); }, [openId, page]);
  // The guided tour: once per visit on the queue, once the invoices are in (it points at a row).
  const [tour, setTour] = useState(false);
  // "Don't show the tour" is kept per person on the server, mirrored in this browser for a fast start.
  const [tourPref, setTourPref] = useState<"on" | "off" | null>(null);
  useEffect(() => {
    void getJson<{ ok: boolean; prefs: { tour?: "on" | "off" } }>("/prefs")
      .then((r) => { const t = r.ok && r.prefs.tour ? r.prefs.tour : (tourOff() ? "off" : "on"); setTourPref(t); setTourOff(t === "off"); })
      .catch(() => setTourPref(tourOff() ? "off" : "on"));
  }, []);
  const closeTour = (off: boolean) => {
    markShownThisVisit(); setTourOff(off); setTour(false); setTourPref(off ? "off" : "on");
    void postJson("/prefs", { tour: off ? "off" : "on" }).catch(() => { /* kept in this browser regardless */ });
  };
  const openTour = () => { go("queue"); setMenuFor(null); window.setTimeout(() => setTour(true), 150); };
  const [policy, setPolicy] = useState<PolicyView | null>(null);
  useEffect(() => { void loadPolicy().then((r) => setPolicy(r.view)); }, []);
  // The "⋯" menu on a queue row: which row's is open. Escape or a click elsewhere closes it.
  const [menuFor, setMenuFor] = useState<string | null>(null);
  useEffect(() => {
    if (!menuFor) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      if (e instanceof MouseEvent && (e.target as HTMLElement | null)?.closest(".row-menu")) return;
      setMenuFor(null);
    };
    document.addEventListener("keydown", close);
    document.addEventListener("mousedown", close);
    return () => { document.removeEventListener("keydown", close); document.removeEventListener("mousedown", close); };
  }, [menuFor]);
  // Read it again: anyone with an invoice role, on an invoice still open. FIN-API and
  // FIN-REREAD-ONE check both again; this only decides what to offer.
  const canReread = !!policy?.ok && !!policy.you.role;
  const openState = (s: string | null) => s === "pending" || s === "awaiting_approval";
  async function reread(id: string, fileName: string) {
    setMenuFor(null);
    try {
      const r = await postJson<{ ok: boolean; message: string }>("/reread", { drive_item_id: id, file_name: fileName });
      setSweep(r.message || (r.ok ? "Reading it again." : "Not read again."));
      if (r.ok) window.setTimeout(() => { void load(); }, 75_000);
    } catch (e) {
      setSweep((e as Error).message);
    }
  }
  // The field settings rename, hide and add fields on every invoice, so they are read first.
  const [fieldsView, setFieldsView] = useState<FieldsView | null>(null);
  const onFields = (v: FieldsView | null) => { applyFieldSettings(v?.ok ? v.settings : null); setFieldsView(v); };
  useEffect(() => { void loadFields().then((r) => onFields(r.view)); }, []);
  const [sweep, setSweep] = useState<string | null>(null);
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
  // Open rejections this person handles: the sidebar badge and the "Rejections to resolve" view.
  const mineList = useMemo(() => rejectionsFor(invoices, policy?.you.id ?? "", policy?.you.role ?? ""), [invoices, policy]);
  const mine = useMemo(() => new Set(mineList.map((i) => i.drive_item_id)), [mineList]);
  const rows = useMemo(() => invoices.filter((i) => {
    if (tab === "low_confidence") { if (!heldForConfidence(i)) return false; }
    else if (tab === "to_check") { if (checks.has(i.drive_item_id)) return false; }
    else if (tab === "rejections") { if (!mine.has(i.drive_item_id)) return false; }
    else if (tab !== "all" && bucketOf(i) !== tab) return false;
    if (!q) return true;
    const hay = [i.file_name, i.summary?.vendor_name, i.summary?.invoice_number].filter(Boolean).join(" ").toLowerCase();
    return hay.includes(q.toLowerCase());
  }), [invoices, tab, q, checks, mine]);
  useEffect(() => {
    if (policy && data && tourPref === "on" && page === "queue" && !openId && rows.length > 0 && !shownThisVisit()) setTour(true);
  }, [policy, data, tourPref, page, openId, rows.length]);

  const listed = openId ? invoices.find((i) => i.drive_item_id === openId) ?? null : null;
  // An archived invoice's row is cut down in the table; its full fields and findings come from
  // its archive file, loaded when it is opened (FIN-RETAIN, after 90 days).
  const [archived, setArchived] = useState<{ id: string; fields: any; validation: any; message: string } | null>(null);
  const archivePath = (listed?.fields as any)?._archived as string | undefined;
  useEffect(() => {
    if (!listed || !archivePath || archived?.id === listed.drive_item_id) return;
    let live = true;
    postJson<{ ok: boolean; message: string; fields: any; validation: any }>("/archive", { path: archivePath })
      .then((r) => { if (live) setArchived({ id: listed.drive_item_id, fields: r.ok ? r.fields : null, validation: r.ok ? r.validation : null, message: r.ok ? "" : r.message }); })
      .catch((e) => { if (live) setArchived({ id: listed.drive_item_id, fields: null, validation: null, message: String(e?.message ?? e) }); });
    return () => { live = false; };
  }, [listed, archivePath, archived?.id]);
  const current = listed && archivePath && archived?.id === listed.drive_item_id && archived.fields
    ? { ...listed, fields: archived.fields, validation: { ...(archived.validation ?? {}), ...pick(listed.validation, ["decisions", "rejection", "approval", "netsuite"]) } }
    : listed;

  // Upload invoice: for people without the SharePoint New Invoices folder. Each PDF goes into New Invoices and
  // through the same pipeline; the queue refreshes once it has had time to be read.
  const fileInput = useRef<HTMLInputElement | null>(null);
  async function upload(files: FileList | null, notPdf = 0) {
    const list = Array.from(files ?? []);
    if (!list.length) return;
    const done: string[] = [], failed: string[] = [];
    for (const [n, f] of list.entries()) {
      setSweep(`Uploading ${list.length > 1 ? `${n + 1} of ${list.length}: ` : ""}${f.name}…`);
      try {
        if (f.size > 4 * 1024 * 1024) throw new Error("over 4 MB");
        const b64 = await new Promise<string>((ok, no) => {
          const rd = new FileReader();
          rd.onload = () => ok(String(rd.result).replace(/^data:[^,]*,/, ""));
          rd.onerror = () => no(new Error("could not be read"));
          rd.readAsDataURL(f);
        });
        const r = await postJson<{ ok: boolean; name: string; message: string }>("/upload", { file_name: f.name, content_base64: b64 });
        if (r.ok) done.push(r.name); else failed.push(`${f.name}: ${r.message}`);
      } catch (e) {
        failed.push(`${f.name}: ${(e as Error).message}`);
      }
    }
    if (fileInput.current) fileInput.current.value = "";
    setSweep([
      done.length ? `Uploaded ${done.length === 1 ? done[0] : `${done.length} files`}. It is being read now and appears in the queue in about two minutes.` : "",
      failed.length ? `Not uploaded: ${failed.join("; ")}.` : "",
      notPdf ? `${notPdf} file${notPdf === 1 ? " was" : "s were"} left out: only PDFs can be uploaded.` : "",
    ].filter(Boolean).join(" "));
    if (done.length) window.setTimeout(() => { void load(); }, 120_000);
  }

  // Drop PDFs anywhere on the page to upload them, the same as "Upload invoice". The counter
  // copes with dragenter/dragleave firing for every element the pointer crosses.
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  useEffect(() => {
    const enter = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current++; setDragging(true); };
    const over = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const leave = (e: DragEvent) => { if (!hasFiles(e)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); dragDepth.current = 0; setDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      const pdfs = files.filter((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
      if (!pdfs.length) { setSweep("Only PDF invoices can be uploaded."); return; }
      const dt = new DataTransfer(); pdfs.forEach((f) => dt.items.add(f));
      void upload(dt.files, files.length - pdfs.length);
    };
    window.addEventListener("dragenter", enter); window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave); window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter); window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave); window.removeEventListener("drop", drop);
    };
  });

  async function runSweep() {
    setSweep("Looking in New Invoices…");
    try {
      const r = await postJson<{ ok: boolean; dispatched: number; message: string }>("/sweep", {});
      setSweep(r.ok ? (r.dispatched ? `Picked up ${r.dispatched} new file${r.dispatched === 1 ? "" : "s"}. Results appear in about a minute.` : "No new files in New Invoices.") : r.message);
    } catch (e) {
      setSweep((e as Error).message);
    }
  }

  return (
    <div className={`app${navOpen ? "" : " nav-collapsed"}`}>
      {dragging && <div className="drop-overlay" aria-hidden="true"><div>Drop PDF invoices to upload them</div></div>}
      <aside className="sidebar" aria-label="Pages">
        <button className="side-brand" onClick={() => go("queue")} title="Invoice review">
          <span className="mark">AP</span>
          <span className="side-text"><strong>Invoice review</strong><span className="eyebrow">Accounts payable</span></span>
        </button>
        <div data-tour="nav">
        <nav className="side-group" aria-label="Invoices">
          <span className="side-label eyebrow">Invoices</span>
          <SideItem icon={<Inbox />} label="Queue" active={page === "queue"} onClick={() => go("queue")} badge={s.needs_review || undefined}
            badgeTitle={`${s.needs_review} need checking`} />
          <SideItem icon={<CircleX />} label="Rejections" active={page === "queue" && tab === "rejections"} onClick={() => { go("queue"); setTab("rejections"); }}
            badge={mineList.length || undefined} badgeTitle={`${mineList.length} rejection${mineList.length === 1 ? "" : "s"} for you to resolve`} />
          <SideItem icon={<Mail />} label="Emails" active={showEmails} onClick={() => go("emails")} badge={emailToCheck || undefined} />
          <SideItem icon={<BarChart3 />} label="Metrics" active={showMetrics} onClick={() => go("metrics")} />
        </nav>
        <nav className="side-group" aria-label="Settings" data-tour="nav-settings">
          <span className="side-label eyebrow">Settings</span>
          <SideItem icon={<ListChecks />} label="Fields" active={showFields} onClick={() => go("fields")} />
          <SideItem icon={<SlidersHorizontal />} label="Rules" active={showRules} onClick={() => go("rules")} />
          <SideItem icon={<ShieldCheck />} label="Approval policy" active={showPolicy} onClick={() => go("policy")} />
        </nav>
        </div>
        {policy && (
          <div className="side-foot" data-tour="account">
            <button className="side-you" onClick={() => go("policy")}
              title={`Signed in as ${policy.you.id || "unknown"}. Roles are set on the Approval policy page by an admin.`}>
              <span className="side-avatar"><UserRound /></span>
              <span className="side-text">
                <span>{policy.policy?.names?.[policy.you.id] || "You"}</span>
                <span className="eyebrow">{policy.you.role ? ROLE_NAME[policy.you.role] : "No invoice role"}{policy.you.rules_editor && policy.you.role !== "admin" ? " · Rules editor" : ""}</span>
              </span>
            </button>
          </div>
        )}
      </aside>
      <div className="nav-scrim" onClick={() => setNavOpen(false)} aria-hidden="true" />
      <div className="main-col">
      <header className="topbar">
        <button className="icon-btn" onClick={toggleNav} aria-label={navOpen ? "Hide the sidebar" : "Show the sidebar"} aria-expanded={navOpen}><PanelLeft /></button>
        <span className="rule hide-sm" />
        <span className="eyebrow hide-sm">Read <span className="slash">/</span> Checked <span className="slash">/</span> Approved</span>
        <div className="top-actions">
          {data?.generated_at && <span className="muted small hide-sm">as of {when(data.generated_at)}</span>}
          <button className="primary" data-tour="upload" onClick={() => fileInput.current?.click()}><Upload size={15} />Upload invoice</button>
          <input ref={fileInput} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => void upload(e.target.files)} />
          <button className="ghost hide-sm" onClick={() => void runSweep()} title="Look in the SharePoint New Invoices folder now instead of waiting for the next check">Check for new files</button>
          <button className="ghost" data-tour="tour-button" onClick={openTour} title="A short walkthrough of this screen"><Compass size={15} />Tour</button>
          <button className="icon-btn" onClick={() => { void load(); void loadChecks(); }} disabled={loading} aria-label="Refresh" title={loading ? "Loading…" : "Refresh"}><RefreshCw /></button>
          <button className="icon-btn" onClick={toggleTheme} aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"}>{theme === "dark" ? <Sun /> : <Moon />}</button>
        </div>
      </header>
      <div className="content">

      {sweep && <div className="banner info" role="status">{sweep}</div>}
      {error && <div className="banner error" role="alert">{error}</div>}
      {checkError && <div className="banner error" role="alert">{checkError}</div>}
      {listed && archivePath && archived?.id === listed.drive_item_id && archived.message && (
        <div className="banner error" role="alert">This invoice is archived and its full detail could not be loaded: {archived.message}</div>
      )}
      {policy && !policy.ok && !showPolicy && (
        <div className="banner error" role="alert">
          Approvals are stopped: the approval policy failed its check ({policy.problem}){" "}
          <button className="link" onClick={() => go("policy")}>Open the approval policy</button>
        </div>
      )}
      {fieldsView && !fieldsView.ok && !showFields && !showRules && (
        <div className="banner error" role="alert">
          Every new invoice is held for review: the field settings failed their check ({fieldsView.problem}){" "}
          <button className="link" onClick={() => go("fields")}>Open the fields</button>
        </div>
      )}

      {showEmails ? (
        <Emails invoices={invoices} onOpen={(id) => { setPage("queue"); setOpenId(id); }} onBack={() => setPage("queue")} onLoaded={setEmails} />
      ) : showPolicy ? (
        <Policy invoices={invoices} limitsInForce={fieldsView?.ok ? fieldsView.limits_in_force : undefined} onBack={() => setPage("queue")} onChanged={setPolicy} />
      ) : showRules ? (
        <Rules onBack={() => setPage("queue")} onChanged={onFields} />
      ) : showFields ? (
        <Fields onBack={() => setPage("queue")} onChanged={onFields} />
      ) : showMetrics ? (
        <Metrics invoices={invoices} checks={checks} onBack={() => setPage("queue")} />
      ) : current ? (
        <Detail
          invoice={current}
          onBack={() => setOpenId(null)}
          onDecided={async () => { await load(); }}
          policy={policy}
          all={invoices}
          onOpen={(id) => setOpenId(id)}
          check={checks.get(current.drive_item_id) ?? null}
          email={emailFor.get(current.drive_item_id) ?? null}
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
          <div className="page-head">
            <span className="eyebrow">Invoices</span>
            <h1>Queue <Help title="How the queue works" tour="help">
              <p>Every PDF put in the SharePoint <strong>New Invoices</strong> folder, or uploaded here, is read, checked against the rules and then either:</p>
              <ul>
                <li><strong>settled on its own</strong>: approved when nothing holds it and it is within the approval limit, or filed when it is a receipt with nothing to pay; or</li>
                <li><strong>held here for a person</strong>, with the reason in the Why column.</li>
              </ul>
              <p>Open an invoice to see the page beside what was read. Correct anything that was misread, then approve or reject. Your corrections teach the read: once reviewers make the same fix for a vendor three times, the read makes it for that vendor's next invoices.</p>
              <p>Who may approve what is set on the Approval policy page.</p>
            </Help></h1>
            <p>What needs a person comes first, with the reason. Everything the pipeline settled on its own is under Approved and Everything.</p>
          </div>
          <section className="tiles" aria-label="Summary" data-tour="tiles">
            <Tile value={s.needs_review} label="Need checking" tone={s.needs_review ? "amber" : undefined} onClick={() => setTab("needs_review")} />
            <Tile value={s.needs_approval} label="Need approval only" onClick={() => setTab("needs_approval")} />
            <Tile value={s.held_money} label="Held: duplicate, paid, bank" tone={s.held_money ? "red" : undefined} onClick={() => setTab("needs_review")} />
            <Tile value={s.touchless_pct === null ? "—" : `${s.touchless_pct}%`} label="No person needed" />
            <Tile value={s.total} label="Documents on file" onClick={() => setTab("all")} />
            <Tile value={`${checkedCount} of ${s.total}`} label="Checked by a person" onClick={() => setTab("to_check")} />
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
            <section className="inflight" aria-label="In progress or failed">
              <span className="inflight-head">In progress or failed <Help title="In progress or failed">
                <p>Files picked up from New Invoices that are not in the queue yet.</p>
                <ul>
                  <li><strong>processing</strong>: being read now. It appears in the queue within a few minutes.</li>
                  <li><strong>failed</strong>: something stopped the read, usually a service that did not answer in time. Hover the file for the full note. <strong>Try again</strong> puts the PDF back in New Invoices and reads it from the start.</li>
                </ul>
                <p>A file that fails again the same way needs someone to look at the workflow run named in the note.</p>
              </Help>:</span>
              {data!.in_flight.map((f) => (
                <span key={f.drive_item_id} title={f.note ?? undefined}>
                  <span className={`pill ${f.status === "failed" ? "red" : ""}`}>{f.status}</span> {f.file_name}
                  {f.note && <span className="muted"> · {shortNote(f.note)}</span>}
                  {canReread && f.status === "failed" && (
                    <button type="button" className="link" onClick={() => void reread(f.drive_item_id, f.file_name)}>Try again</button>
                  )}
                </span>
              ))}
            </section>
          )}

          <div className="toolbar">
            <div className="filter-line" data-tour="filters">
              <select className="view-pick" aria-label="Which invoices" value={tab} onChange={(e) => setTab(e.target.value as Tab)}>
                {TABS.map((t) => {
                  const n = t.key === "all" ? s.total : t.key === "low_confidence" ? lowCount : t.key === "to_check" ? s.total - checkedCount : t.key === "rejections" ? mineList.length : s[t.key];
                  return <option key={t.key} value={t.key}>{t.label} ({n})</option>;
                })}
              </select>
            <input className="search" placeholder="Search vendor, invoice number or file" aria-label="Search"
              value={q} onChange={(e) => setQ(e.target.value)} />
              <Help title="The views">
                <ul className="help-defs">
                  <li><strong>Needs review</strong>: something needs a person: a finding to check, a doubtful read, or money held (duplicate, already paid, changed bank details).</li>
                  <li><strong>Needs approval</strong>: read cleanly and nothing found, held only because the amount is over the limit. A manager approves.</li>
                  <li><strong>Low confidence</strong>: within Needs review, the ones held because the read itself is in doubt. The Why column says which field.</li>
                  <li><strong>Approved</strong>: approved by a person or automatically.</li>
                  <li><strong>Filed receipts</strong>: receipts and statements with nothing to pay, kept on file.</li>
                  <li><strong>Rejected</strong>: rejected by a person, with the reason.</li>
                  <li><strong>Everything</strong>: every document on file.</li>
                  <li><strong>To check</strong>: invoices nobody has checked the read of yet, settled or not. Checking a read is how the metrics know how accurate the reading is.</li>
                </ul>
              </Help>
            </div>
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
                  <tr><th>Vendor</th><th>Invoice</th><th className="num">Amount</th><th>Why</th><th>Received</th><th className="row-action"><span className="sr-only">Actions</span></th></tr>
                </thead>
                <tbody>
                  {rows.map((i, n) => {
                    const why = tab === "low_confidence" ? confidenceLine(i) : whyLine(i);
                    return (
                      <tr key={i.drive_item_id} onClick={() => setOpenId(i.drive_item_id)} tabIndex={0} data-tour={n === 0 ? "queue-row" : undefined}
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
                        <td className="row-action" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                          <div className="row-menu" data-tour={n === 0 ? "row-menu" : undefined}>
                            <button className="ghost small" aria-label={`Actions for ${i.file_name}`} aria-haspopup="menu" aria-expanded={menuFor === i.drive_item_id}
                              onClick={() => setMenuFor((m) => (m === i.drive_item_id ? null : i.drive_item_id))}>⋯</button>
                            {menuFor === i.drive_item_id && (
                              <div className="menu" role="menu">
                                <button role="menuitem" onClick={() => { setMenuFor(null); setOpenId(i.drive_item_id); }}>Open</button>
                                {canReread && openState(i.review_state) && (
                                  <button role="menuitem" onClick={() => void reread(i.drive_item_id, i.file_name)}
                                    title="Read the fields again from the page words saved at the first read. No new OCR; corrections and decisions are kept.">
                                    Read it again
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </main>
      )}
      </div>
      </div>
      <Assistant invoices={invoices} onChanged={() => { void load(); }} />
      {tour && <Tour role={policy?.you.role ?? ""} rulesEditor={!!policy?.you.rules_editor} onClose={closeTour} />}
    </div>
  );
}

function SideItem({ icon, label, active, onClick, badge, badgeTitle }: {
  icon: React.ReactNode; label: string; active: boolean; onClick: () => void; badge?: number; badgeTitle?: string;
}) {
  return (
    <button className={`side-item${active ? " active" : ""}`} onClick={onClick} aria-current={active ? "page" : undefined} title={label}>
      {icon}<span className="side-text">{label}</span>
      {badge ? <span className="side-badge" title={badgeTitle}>{badge}</span> : null}
    </button>
  );
}

/** A failure note in a few words; the whole note is the hover text. */
function shortNote(note: string): string {
  const step = /\(([^)]{3,60})\)/.exec(note);
  if (step) return `stopped at "${step[1]}"`;
  return note.length > 70 ? `${note.slice(0, 70).trim()}…` : note;
}

function Tile({ value, label, tone, onClick }: { value: number | string; label: string; tone?: "amber" | "red"; onClick?: () => void }) {
  const body = (<><span className={`tile-value ${tone ?? ""}`}>{value}</span><span className="tile-label">{label}</span></>);
  return onClick
    ? <button className="tile" onClick={onClick}>{body}</button>
    : <div className="tile">{body}</div>;
}

/** The named keys of an object that are set. */
function pick(o: any, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (o && o[k] !== undefined) out[k] = o[k];
  return out;
}
