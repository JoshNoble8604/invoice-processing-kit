import { useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import { wordsFromRuns, type PageWords } from "@project/lib/locate";

// The invoice as received, drawn page by page at the width of its column, with an outline
// wherever a field was read. The browser's own PDF viewer was used before; it spends a strip
// of the pane on page thumbnails, shrinks the page to fit, and cannot be drawn on.
//
// Boxes come from the pipeline (fields_json b: { page, left, top, width, height }, fractions
// of the page). A field with no box was not found on the page, and nothing is drawn for it.
//
// With a field selected, dragging on the page draws its box: onDraw gets the rectangle in the
// same fractions, and the screen that embeds this decides what it means.

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

export type FieldBox = { page: number; left: number; top: number; width: number; height: number };
/** id tells apart the boxes of one key (a line item's parts); a quiet box is not labelled or scrolled to. */
export type Marked = { key: string; label: string; box: FieldBox; tone: "ok" | "low" | "flagged" | "human" | "policy"; id?: string; quiet?: boolean };

function Page({ pdf, number, marks, active, onPick, onDraw }: {
  pdf: pdfjsLib.PDFDocumentProxy; number: number; marks: Marked[]; active: string | null; onPick: (key: string) => void;
  onDraw?: (box: FieldBox) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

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
      setDrag(null);
      // A click, not a drag: too small to be a box.
      if (box.width > 0.004 && box.height > 0.003 && onDraw) onDraw({ page: number, ...box });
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
    <div ref={wrapRef} className={`page ${onDraw ? "drawable" : ""}`} style={ratio ? { aspectRatio: `1 / ${ratio}` } : undefined}
      onMouseDown={(e) => {
        if (!onDraw || e.button !== 0 || (e.target as HTMLElement).closest(".mark-box")) return;
        e.preventDefault();
        const p = at(e);
        setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
      }}>
      <canvas ref={canvasRef} />
      {drag && (() => { const b = rect(drag); return (
        <div className="draw-box" style={{ left: `${b.left * 100}%`, top: `${b.top * 100}%`, width: `${b.width * 100}%`, height: `${b.height * 100}%` }} />
      ); })()}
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

export default function DocView({ bytes, marks, active, onPick, showAll, onDraw, onTextLayer }: {
  bytes: Uint8Array; marks: Marked[]; active: string | null; onPick: (key: string) => void; showAll: boolean;
  /** Set while a field is selected: a box dragged on the page is that field's. */
  onDraw?: (box: FieldBox) => void;
  /** Given, the PDF's own words with positions are read once and handed over. */
  onTextLayer?: (words: PageWords) => void;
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
          marks={visible.filter((m) => m.box.page === i + 1)} />
      ))}
    </div>
  );
}
