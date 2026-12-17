import { useRef, type ReactNode } from "react";
import { CircleHelp, X } from "lucide-react";

// A "?" beside anything that may need explaining. It opens a short modal; Escape, the X or a
// click outside closes it. The native <dialog> keeps focus inside while it is open.
export default function Help({ title, children, tour }: { title: string; children: ReactNode; tour?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className="help-btn" aria-label={`About: ${title}`} title={`About: ${title}`} data-tour={tour}
        onClick={(e) => { e.stopPropagation(); ref.current?.showModal(); }}>
        <CircleHelp />
      </button>
      <dialog ref={ref} className="help-modal" aria-label={title}
        onClick={(e) => { e.stopPropagation(); if (e.target === ref.current) ref.current?.close(); }}>
        <div className="help-inner">
          <div className="help-head">
            <span className="eyebrow">Help</span>
            <button type="button" className="icon-btn" aria-label="Close" onClick={() => ref.current?.close()}><X /></button>
          </div>
          <h2>{title}</h2>
          <div className="help-body">{children}</div>
        </div>
      </dialog>
    </>
  );
}
