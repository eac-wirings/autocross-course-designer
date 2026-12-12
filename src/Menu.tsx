import { useEffect, useRef, useState, type ReactNode } from "react";

export type MenuEntry =
  | { label: ReactNode; onClick: () => void; disabled?: boolean; hint?: string; title?: string }
  | { heading: ReactNode }
  | "sep"
  | false
  | null
  | undefined;

/** A toolbar button that opens a dropdown list of actions. */
export function Menu({ label, items, className, title, align = "left" }: {
  label: ReactNode; items: MenuEntry[]; className?: string; title?: string; align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, [open]);

  return (
    <div className="menu" ref={ref}>
      <button className={`menu-btn${open ? " on" : ""}${className ? ` ${className}` : ""}`} onClick={() => setOpen(!open)} title={title} aria-haspopup="menu" aria-expanded={open}>
        {label} <span className="caret" aria-hidden>▾</span>
      </button>
      {open && (
        <div className={`menu-list ${align}`} role="menu">
          {items.map((it, i) => {
            if (!it) return null;
            if (it === "sep") return <div key={i} className="menu-sep" role="separator" />;
            if ("heading" in it) return <div key={i} className="menu-heading">{it.heading}</div>;
            return (
              <button key={i} role="menuitem" disabled={it.disabled} title={it.title} onClick={() => { setOpen(false); it.onClick(); }}>
                <span>{it.label}</span>{it.hint && <kbd>{it.hint}</kbd>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
