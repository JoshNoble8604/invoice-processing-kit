import { useEffect, useRef, useState } from "react";

// A dropdown drawn in the page. A native <select> opens an OS-drawn menu that screen capture
// never records, so a viewer of a recording saw the value change with no menu ever opening.
export type PickOption = { value: string; label: string };

export function Pick({ value, options, onChange, ariaLabel, placeholder, className, disabled }: {
  value: string; options: PickOption[]; onChange: (v: string) => void;
  ariaLabel?: string; placeholder?: string; className?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const box = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", off);
    return () => document.removeEventListener("mousedown", off);
  }, [open]);

  const choose = (v: string) => { setOpen(false); if (v !== value) onChange(v); };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { setOpen(false); return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) { setOpen(true); setHi(Math.max(0, options.findIndex((o) => o.value === value))); return; }
      setHi((h) => (h + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
    }
    if ((e.key === "Enter" || e.key === " ") && open && hi >= 0) { e.preventDefault(); choose(options[hi].value); }
  };

  return (
    <div className={`pick ${className ?? ""}`} ref={box} onKeyDown={key}>
      <button type="button" className="pick-button" aria-haspopup="listbox" aria-expanded={open}
        aria-label={ariaLabel} disabled={disabled}
        onClick={() => { setOpen((o) => !o); setHi(options.findIndex((o) => o.value === value)); }}>
        <span className={current ? "" : "muted"}>{current?.label ?? placeholder ?? ""}</span>
        <span className="pick-caret" aria-hidden>▾</span>
      </button>
      {open && (
        <ul className="pick-list" role="listbox" aria-label={ariaLabel}>
          {options.map((o, i) => (
            <li key={o.value} role="option" aria-selected={o.value === value}
              className={`${o.value === value ? "on" : ""} ${i === hi ? "hi" : ""}`}
              onMouseEnter={() => setHi(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(o.value)}>
              {o.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
