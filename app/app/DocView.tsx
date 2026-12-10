import { useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import { pickAt, wordsFromRuns, type PageWords, type Word } from "@project/lib/locate";

// The invoice as received, drawn page by page at the width of its column, with an outline
// wherever a field was read. The browser's own PDF viewer was used before; it spends a strip
// of the pane on page thumbnails, shrinks the page to fit, and cannot be drawn on.
//
// Boxes come from the pipeline (fields_json b: { page, left, top, width, height }, fractions
// of the page). A field with no box was not found on the page, and nothing is drawn for it.
//
// With a field selected, dragging on the page draws its box: onDraw gets the rectangle in the
// same fractions, and the screen that embeds this decides what it means. Where the page has
// words, pointing at one outlines the phrase it is in, and a click takes that phrase as if its
// box had been drawn (Alt / Option takes the one word). The pick can be wrong on a crowded
// line or a value over two lines, so a drag always draws a box instead: dragging is the override.

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

export type FieldBox = { page: number; left: number; top: number; width: number; height: number };
/** id tells apart the boxes of one key (a line item's parts); a quiet box is not labelled or scrolled to. */
export type Marked = { key: string; label: string; box: FieldBox; tone: "ok" | "low" | "flagged" | "human" | "policy"; id?: string; quiet?: boolean };

type Hover = { box: FieldBox; text: string };

/** A press that moves less than this, in screen pixels, is a click, not a drag. */
const CLICK_PX = 4;

function Page({ pdf, number, marks, active, onPick, onDraw, words }: {
  pdf: pdfjsLib.PDFDocumentProxy; number: number; marks: Marked[]; active: string | null; onPick: (key: string) => void;
  onDraw?: (box: FieldBox) => void;
  /** This page's words, for picking a value by clicking it. */
  words?: Word[];
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  // What was under the pointer when the button went down, and where, to tell a click from a drag.
  const press = useRef<{ hover: Hover | null; cx: number; cy: number } | null>(null);
  const pickable = !!onDraw && !!words?.length;

  function hoverAt(e: { clientX: number; clientY: number; altKey: boolean }): Hover | null {
    if (!pickable) return null;
    const p = at(e);
    const hit = pickAt({ n: number, w: words! }, p.x, p.y, ratio ?? undefined);
    if (!hit) return null;
    return e.altKey ? { box: hit.word, text: hit.wordText } : { box: hit.phrase, text: hit.text };
  }
  useEffect(() => { if (!pickable) setHover(null); }, [pickable]);

  function at(e: { clientX: number; clientY: number }) {
    const r = wrapRef.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  }
  const rect = (d: { x0: number; y0: number; x1: number; y1: number }) => ({
    left: Math.min(d.x0, d.x1), top: Math.min(d.y0, d.y1), width: Math.abs(d.x1 - d.x0), height: Math.abs(d.y1 - d.y0) });

  // The drag is followed on the window, so running off the edge of the page does not lose it.
  useEffect(() => {
    if (!drag) return;
    const move = (e: MouseEvent) => { const p = at(e); setDrag((d) => d && { ...d, x1: p.x, y1: p.y }); };
    const up = (e: MouseEvent) => {
      const p = at(e);
      const box = rect({ ...drag, x1: p.x, y1: p.y });
      const start = press.current;
      press.current = null;
      setDrag(null);
      if (!onDraw) return;
      const click = !start || Math.hypot(e.clientX - start.cx, e.clientY - start.cy) < CLICK_PX;
      // A click takes the words that were outlined under it; a drag is a box, whatever it covers.
      if (click) { if (start?.hover) onDraw(start.hover.box); return; }
      if (box.width > 0.004 && box.height > 0.003) onDraw({ page: number, ...box });
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
  }, [drag !== null]);

  useEffect(() => {
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    (async () => {
      const page = await pdf.getPage(number);
      const base = page.getViewport({ scale: 1 });
      // Drawn at 2000 device pixels wide and scaled down by CSS, so a zoomed-in figure stays sharp.
      const viewport = page.getViewport({ scale: 2000 / base.width });
      const canvas = canvasRef.current;
      if (!canvas || cancelled) return;
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      setRatio(viewport.height / viewport.width);
      const render = page.render({ canvasContext: canvas.getContext("2d")!, viewport });
      task = render;
      await render.promise.catch(() => {});
    })();
    return () => { cancelled = true; task?.cancel(); };
  }, [pdf, number]);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [active, ratio]);

  return (
    <div ref={wrapRef} className={`page ${onDraw ? "drawable" : ""} ${hover && !drag ? "over-word" : ""}`}
      style={ratio ? { aspectRatio: `1 / ${ratio}` } : undefined}
      onMouseMove={(e) => {
        if (drag) return;
        // Over a field's box, a click picks that field, so nothing is offered beneath it.
        setHover((e.target as HTMLElement).closest(".mark-box") ? null : hoverAt(e));
      }}
      onMouseLeave={() => setHover(null)}
      onMouseDown={(e) => {
        if (!onDraw || e.button !== 0 || (e.target as HTMLElement).closest(".mark-box")) return;
        e.preventDefault();
        const p = at(e);
        press.current = { hover: hoverAt(e), cx: e.clientX, cy: e.clientY };
        setHover(null);
        setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
      }}>
      <canvas ref={canvasRef} />
      {drag && (() => { const b = rect(drag); return (
        <div className="draw-box" style={{ left: `${b.left * 100}%`, top: `${b.top * 100}%`, width: `${b.width * 100}%`, height: `${b.height * 100}%` }} />
      ); })()}
      {hover && !drag && (
        <div className="hover-box" style={{ left: `${hover.box.left * 100}%`, top: `${hover.box.top * 100}%`,
          width: `${hover.box.width * 100}%`, height: `${hover.box.height * 100}%` }}>
          <span className="hover-label">{hover.text}</span>
        </div>
      )}
      {marks.map((m) => (
        <button key={m.id ?? m.key} type="button" title={m.label}
          ref={m.key === active && !m.quiet ? activeRef : undefined}
          className={`mark-box ${m.tone} ${m.key === active ? "active" : ""}`}
          style={{ left: `${m.box.left * 100}%`, top: `${m.box.top * 100}%`,
            width: `${m.box.width * 100}%`, height: `${m.box.height * 100}%` }}
          onClick={() => onPick(m.key)}>
          {m.key === active && !m.quiet && <span className="mark-label">{m.label}</span>}
        </button>
      ))}
    </div>
  );
}

/**
 * The PDF's own words with their positions, from its text layer. A scan has none, and gives an
 * empty list. Used for invoices read before FIN-P kept the recogniser's words.
 */
async function textLayerWords(pdf: pdfjsLib.PDFDocumentProxy): Promise<PageWords> {
  const pages: PageWords["pages"] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const runs = (content.items as any[]).filter((it) => typeof it.str === "string").map((it) => {
      // Into the page's top-down pixels, so rotation and page offsets come out right.
      const t = pdfjsLib.Util.transform(viewport.transform, it.transform);
      return { str: it.str, x: t[4], baseline: t[5], width: it.width * viewport.scale, fontHeight: Math.hypot(t[2], t[3]) };
    });
    pages.push({ n, w: wordsFromRuns(runs, viewport.width, viewport.height) });
  }
  return { v: 1, pages };
}

export default function DocView({ bytes, marks, active, onPick, showAll, onDraw, onTextLayer, words }: {
  bytes: Uint8Array; marks: Marked[]; active: string | null; onPick: (key: string) => void; showAll: boolean;
  /** Set while a field is selected: a box dragged on the page is that field's. */
  onDraw?: (box: FieldBox) => void;
  /** Given, the PDF's own words with positions are read once and handed over. */
  onTextLayer?: (words: PageWords) => void;
  /** The page words, from the pipeline or the text layer: with them, a click picks a value. */
  words?: PageWords | null;
}) {
  const [pdf, setPdf] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let doc: pdfjsLib.PDFDocumentProxy | null = null;
    let alive = true;
    setPdf(null); setError(null);
    // pdf.js takes ownership of the buffer it is given, so it gets a copy.
    pdfjsLib.getDocument({ data: bytes.slice() }).promise
      .then((d) => {
        doc = d;
        if (!alive) return;
        setPdf(d);
        if (onTextLayer) textLayerWords(d).then((w) => alive && onTextLayer(w)).catch(() => {});
      })
      .catch((e) => alive && setError(`The PDF could not be drawn: ${(e as Error).message}`));
    return () => { alive = false; void doc?.destroy(); };
  }, [bytes]);

  if (error) return <div className="pdf-empty">{error}</div>;
  if (!pdf) return <div className="pdf-empty">Drawing the PDF…</div>;
  const visible = showAll ? marks : marks.filter((m) => m.key === active);
  return (
    <div className="pages">
      {Array.from({ length: pdf.numPages }, (_, i) => (
        <Page key={i} pdf={pdf} number={i + 1} active={active} onPick={onPick} onDraw={onDraw}
          words={words?.pages.find((p) => p.n === i + 1)?.w}
          marks={visible.filter((m) => m.box.page === i + 1)} />
      ))}
    </div>
  );
}
