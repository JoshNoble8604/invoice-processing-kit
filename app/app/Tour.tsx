import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from "react";

// Guided walkthrough, in the same form as the other Helix apps (Purchasing Desk, Supplier Portal):
// a spotlight on each part of the screen with a card explaining it. Opens once per visit on the
// queue; the Tour button in the top bar replays it. "Don't show this" is remembered on this browser.
// Role-aware: an AP user, a manager and an admin can each do different things.

const SESSION_KEY = "finance-tour-shown";
const OFF_KEY = "finance-tour";
export const shownThisVisit = () => { try { return sessionStorage.getItem(SESSION_KEY) === "1"; } catch { return true; } };
export const markShownThisVisit = () => { try { sessionStorage.setItem(SESSION_KEY, "1"); } catch { /* never block the app on the tour */ } };
export const tourOff = () => { try { return localStorage.getItem(OFF_KEY) === "off" || new URLSearchParams(location.search).has("notour"); } catch { return false; } };
export const setTourOff = (off: boolean) => { try { if (off) localStorage.setItem(OFF_KEY, "off"); else localStorage.removeItem(OFF_KEY); } catch { /* storage blocked */ } };

type Step = { target?: string; title: string; body: string };

/** role: "reviewer" (AP user), "approver" (Manager), "admin", or "" (no invoice role). */
export function steps(role: string, rulesEditor: boolean): Step[] {
  const canSettings = role === "admin" || rulesEditor;
  const approve = role === "admin" || role === "approver"
    ? "You can approve past a finding, with a reason, up to your limit, and reject."
    : role === "reviewer" ? "You can approve an invoice once nothing holds it and it is within the limit; anything held goes to a manager."
    : "You have no invoice role yet, so you can look but not decide. An admin gives roles on the Approval policy page.";
  return [
    { title: "Welcome to Invoice review", body: "Every invoice dropped in the SharePoint New Invoices folder, or uploaded here, is read, checked against the rules and either settled on its own or held here for a person, with the reason. This takes about a minute." },
    { target: '[data-tour="nav"]', title: "Where things are", body: "The queue and the metrics, then the settings: the fields read from each invoice, the rules they are checked against, and who may approve what." },
    { target: '[data-tour="tiles"]', title: "The day at a glance", body: "What needs checking, what only needs approving, what is held to protect money (a duplicate, already paid, changed bank details), and how much went through with no person at all. Click a figure to see those invoices." },
    { target: '[data-tour="filters"]', title: "Pick a view, or search", body: "The view picks which invoices are listed: Needs review is the default. Search matches vendor, invoice number or file name, within the view." },
    { target: '[data-tour="queue-row"]', title: "Each invoice, and why it is here", body: "Vendor, number, amount, and in the Why column the one thing that needs a person. Open a row to see the page beside what was read, correct anything, and decide. " + approve },
    { target: '[data-tour="row-menu"]', title: "Read it again", body: "The ⋯ menu reads an open invoice again from the page it was first read from. Your corrections and decisions are kept." },
    { target: '[data-tour="upload"]', title: "Add invoices", body: "Upload a PDF here or drag it anywhere onto the page. It goes into New Invoices and appears in the queue in a few minutes. Check for new files looks in New Invoices now instead of waiting." },
    { target: '[data-tour="nav-settings"]', title: "Settings", body: canSettings
      ? "You can change the fields and rules: approval limits per currency, your company names, and which findings only warn. Every change is versioned with who made it."
      : "The fields, rules and approval policy in force. You can read them; a rules editor or an admin changes them." },
    { target: '[data-tour="help"]', title: "Not sure what something means?", body: "The ? buttons explain the part of the screen they sit beside, in plain words." },
    { target: '[data-tour="assistant"]', title: "Ask Tray", body: "Ask in plain words: \"what is waiting on me?\", \"has this vendor's bank changed?\". It answers from the invoices on file and can prepare a decision for you to confirm." },
    { target: '[data-tour="account"]', title: "You and your role", body: "Who you are signed in as and your invoice role. Click it to see the approval policy and what each role may do." },
    { target: '[data-tour="tour-button"]', title: "Replay this any time", body: "The Tour button opens this walkthrough again. Tick the box below if you would rather it did not open when you come back." },
  ];
}

type Rect = { top: number; left: number; width: number; height: number };
const PAD = 8, CARD_W = 396, MIN_CARD_SPACE = 280;

export default function Tour({ role, rulesEditor, onClose }: { role: string; rulesEditor: boolean; onClose: (off: boolean) => void }) {
  // Steps whose target is not on screen are dropped: a spotlight over nothing reads as a bug.
  const [all, setAll] = useState<Step[]>([]);
  useLayoutEffect(() => { setAll(steps(role, rulesEditor).filter((s) => !s.target || document.querySelector(s.target))); }, [role, rulesEditor]);
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [dontShow, setDontShow] = useState(tourOff());
  const cardRef = useRef<HTMLDivElement>(null);
  const step = all[i], last = i === all.length - 1;
  const finish = () => onClose(dontShow);

  useLayoutEffect(() => {
    if (!step?.target) { setRect(null); return; }
    const el = document.querySelector(step.target);
    if (!el) { setRect(null); return; }
    el.scrollIntoView({ block: "center", behavior: "instant" as ScrollBehavior });
    const measure = () => { const r = el.getBoundingClientRect(); setRect({ top: r.top - PAD, left: r.left - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 }); };
    measure();
    addEventListener("resize", measure); addEventListener("scroll", measure, true);
    return () => { removeEventListener("resize", measure); removeEventListener("scroll", measure, true); };
  }, [step?.target]);
  useEffect(() => { cardRef.current?.focus(); }, [i, all.length]);
  if (!step) return null;

  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") finish();
    else if (e.key === "ArrowRight") { if (last) finish(); else setI(i + 1); }
    else if (e.key === "ArrowLeft" && i > 0) setI(i - 1);
  };
  // Under the target when there is room, otherwise above; a target filling the screen gets a centred card.
  const style: CSSProperties = {};
  const below = rect ? rect.top + rect.height + 14 : 0;
  const roomBelow = rect ? innerHeight - below > MIN_CARD_SPACE : false, roomAbove = rect ? rect.top - 14 > MIN_CARD_SPACE : false;
  const anchored = !!rect && (roomBelow || roomAbove);
  if (rect && anchored) {
    if (roomBelow) style.top = below; else style.bottom = innerHeight - rect.top + 14;
    style.left = Math.max(16, Math.min(rect.left, innerWidth - CARD_W - 16));
  }
  return (
    <div className="tour-layer" role="dialog" aria-modal="true" aria-label="Invoice review walkthrough" onKeyDown={onKey}>
      {rect ? <div className="tour-spotlight" style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }} /> : <div className="tour-dim" />}
      <div className={`tour-card ${anchored ? "anchored" : "centered"}`} style={style} ref={cardRef} tabIndex={-1}>
        <p className="eyebrow">{i === 0 ? "Getting started" : `Step ${i} of ${all.length - 1}`}</p>
        <h3>{step.title}</h3>
        <p className="tour-body">{step.body}</p>
        <label className="tour-optout">
          <input type="checkbox" checked={dontShow} onChange={(e) => setDontShow(e.target.checked)} />
          <span>Don't show this when I open the app</span>
        </label>
        <div className="tour-dots" aria-hidden="true">{all.map((_, d) => <span key={d} className={d === i ? "on" : d < i ? "done" : ""} />)}</div>
        <div className="tour-actions">
          {!last ? <button className="tour-skip" onClick={finish}>Skip tour</button> : <span />}
          <div className="tour-nav">
            {i > 0 && <button className="ghost" onClick={() => setI(i - 1)}>Back</button>}
            <button className="primary" onClick={() => (last ? finish() : setI(i + 1))}>{i === 0 ? "Start tour" : last ? "Finish" : "Next"}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
