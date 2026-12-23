import { X } from "lucide-react";
import { useCallback, useEffect, useRef, type ReactNode } from "react";

/**
 * US-2312: the toolbar and the diagram, in the page or as a modal over it. A native dialog would have to
 * draw the diagram anew, and lose its zoom and opened cards. So this stays the same element, and the
 * rest of the page is made inert while it is a modal.
 */
export function LineageStage({ full, title, onClose, children }: { full: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    onClose();
    ref.current!.querySelector<HTMLElement>("[data-full-screen]")?.focus();
  }, [onClose]);

  useEffect(() => {
    if (!full) return;
    const others: HTMLElement[] = [];
    for (let el: HTMLElement = ref.current!; el !== document.body; el = el.parentElement!) {
      for (const other of el.parentElement!.children) {
        if (other !== el && other instanceof HTMLElement && !other.inert) others.push(other);
      }
    }
    for (const other of others) other.inert = true;
    return () => {
      for (const other of others) other.inert = false;
    };
  }, [full]);

  // On the window, so that everything inside gets to use the Escape key first.
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, close]);

  return (
    <div
      ref={ref}
      className="lin-stage"
      {...(full && { "data-full": true, role: "dialog", "aria-modal": true, "aria-labelledby": "lineage-stage-title" })}
    >
      {full && (
        <div className="lin-stage__head">
          <h2 id="lineage-stage-title">{title}</h2>
          <button type="button" className="btn btn--ghost btn--icon btn--sm" aria-label="Close full screen" title="Close full screen" onClick={close}>
            <X aria-hidden size={18} />
          </button>
        </div>
      )}
      {children}
    </div>
  );
}
