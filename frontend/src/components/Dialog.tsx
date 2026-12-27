import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type SyntheticEvent } from "react";

export interface DialogPagination {
  index: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
}

interface Props {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Presentation mode: centered modal (default) or right-docked detail drawer. */
  variant?: "modal" | "drawer";
  /** Wider tier: 960px for modal, 640px for drawer. */
  wide?: boolean;
  /** Optional record stepping controls shown in the drawer header (existing-record drawers only). */
  pagination?: DialogPagination;
  /** Optional key that resets the dirty-form snapshot when the displayed record changes. */
  recordKey?: string | number | null;
  /** US-1803: when true (e.g. an import commit is in flight), block accidental dismissal. */
  preventClose?: boolean;
}

type PendingAction = "close" | "prev" | "next" | null;

let openDialogCount = 0;
let savedOverflow = "";
let savedPaddingRight = "";

function lockBackgroundScroll() {
  if (openDialogCount === 0) {
    const root = document.documentElement;
    const scrollbarWidth = window.innerWidth - root.clientWidth;
    savedOverflow = root.style.overflow;
    savedPaddingRight = document.body.style.paddingRight;
    root.style.overflow = "hidden";
    if (scrollbarWidth > 0) {
      document.body.style.paddingRight = `${scrollbarWidth}px`;
    }
  }
  openDialogCount += 1;
}

function unlockBackgroundScroll() {
  openDialogCount = Math.max(0, openDialogCount - 1);
  if (openDialogCount === 0) {
    document.documentElement.style.overflow = savedOverflow;
    document.body.style.paddingRight = savedPaddingRight;
  }
}

/** Snapshot all editable form controls inside the dialog body, ignoring search/filter inputs and what tracks itself with `data-dirty`. */
function snapshotForms(container: HTMLElement | null): string {
  if (!container) return "";
  const forms = container.querySelectorAll<HTMLFormElement>("form:not([role='search'], [data-dirty])");
  const values: string[] = [];
  forms.forEach((form, formIdx) => {
    const controls = form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      "input, select, textarea",
    );
    controls.forEach((el, idx) => {
      if (el.dataset.noDirty !== undefined) return;
      if (el instanceof HTMLInputElement) {
        if (el.type === "hidden" || el.type === "submit" || el.type === "button" || el.type === "reset" || el.type === "search") {
          return;
        }
        if (el.type === "checkbox" || el.type === "radio") {
          values.push(`${formIdx}:${idx}:${el.name}=${el.checked}`);
          return;
        }
      }
      if (el instanceof HTMLSelectElement && el.multiple) {
        const selected = Array.from(el.selectedOptions)
          .map((o) => o.value)
          .join(",");
        values.push(`${formIdx}:${idx}:${el.name}=${selected}`);
        return;
      }
      values.push(`${formIdx}:${idx}:${el.name}=${el.value}`);
    });
  });
  return values.join("|");
}

/** Changes on their way can't be dropped any more, and what is refused must be seen. */
const isSaving = (container: HTMLElement | null) => !!container?.querySelector("[data-saving='true']");

/** Ignore row clicks originating from interactive descendants so links, buttons, and tree toggles work normally. */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("a, button, input, select, textarea, label, [role='button'], [role='link']") !== null
  );
}

/** Build header pagination props for an existing-record drawer from the visible table list. */
export function buildDrawerPagination<T extends { id: string }>(
  items: readonly T[] | null | undefined,
  selected: T | null,
  onSelect: (item: T) => void,
): DialogPagination | undefined {
  if (!items || items.length === 0 || !selected) return undefined;
  const index = items.findIndex((item) => item.id === selected.id);
  if (index === -1) return undefined;
  return {
    index,
    total: items.length,
    onPrev: () => {
      const prev = items[index - 1];
      if (prev) onSelect(prev);
    },
    onNext: () => {
      const next = items[index + 1];
      if (next) onSelect(next);
    },
  };
}

/** Smoothly scroll the active `tr.is-selected` row into view when selection changes. */
export function useScrollSelectedIntoView(selectedId: string | null | undefined) {
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  useEffect(() => {
    if (!selectedId || !tbodyRef.current) return;
    const row = tbodyRef.current.querySelector<HTMLElement>("tr.is-selected");
    if (!row) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [selectedId]);
  return tbodyRef;
}

/** Asks before unsaved changes are dropped. */
export function DirtyBar({ closing, onKeep, onDiscard }: { closing: boolean; onKeep: () => void; onDiscard: () => void }) {
  return (
    <div className="dialog__dirty-bar" role="alert">
      <span>You have unsaved changes.</span>
      <div className="dialog__dirty-actions">
        <button type="button" className="btn btn--secondary btn--sm" autoFocus onClick={onKeep}>
          Keep editing
        </button>
        <button type="button" className="btn btn--danger btn--sm" onClick={onDiscard}>
          {closing ? "Discard changes" : "Discard & continue"}
        </button>
      </div>
    </div>
  );
}

/** Native <dialog>: focus trap, Escape and inert background come from the browser. */
export function Dialog({
  open,
  title,
  onClose,
  children,
  variant = "modal",
  wide = false,
  pagination,
  recordKey,
  preventClose = false,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  /** The forms as they were when the record was shown. Taken a frame later, so it names its record. */
  const initialSnapshotRef = useRef<{ key: string; forms: string } | null>(null);
  const mouseDownOnBackdropRef = useRef(false);
  const [confirmState, setConfirmState] = useState<{ action: PendingAction; key: string } | null>(null);
  const titleId = useId(); // unique per dialog, so each one is announced by its own title

  const effectiveKey = String(recordKey ?? pagination?.index ?? title);
  const confirmAction = open && confirmState?.key === effectiveKey ? confirmState.action : null;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    lockBackgroundScroll();
    return () => unlockBackgroundScroll();
  }, [open]);

  useEffect(() => {
    if (!open) {
      initialSnapshotRef.current = null;
      return;
    }
    const frame = requestAnimationFrame(() => {
      initialSnapshotRef.current = { key: effectiveKey, forms: snapshotForms(bodyRef.current) };
      if (bodyRef.current) bodyRef.current.scrollTop = 0;
    });
    return () => cancelAnimationFrame(frame);
  }, [open, effectiveKey]);

  const isDirty = useCallback(() => {
    // BUG-233: a part that knows whether it is changed says so. Its form may come and go.
    if (open && bodyRef.current?.querySelector("[data-dirty='true']")) return true;
    const initial = initialSnapshotRef.current;
    // Without a snapshot of this record it was shown, or saved, less than a frame ago.
    return open && initial?.key === effectiveKey && snapshotForms(bodyRef.current) !== initial.forms;
  }, [open, effectiveKey]);

  const requestClose = useCallback(() => {
    if (preventClose || isSaving(bodyRef.current)) return;
    if (isDirty()) {
      setConfirmState({ action: "close", key: effectiveKey });
      return;
    }
    onClose();
  }, [effectiveKey, isDirty, onClose, preventClose]);

  const requestStep = useCallback(
    (dir: "prev" | "next") => {
      if (!pagination || isSaving(bodyRef.current)) return;
      if (isDirty()) {
        setConfirmState({ action: dir, key: effectiveKey });
        return;
      }
      if (dir === "prev") pagination.onPrev();
      else pagination.onNext();
    },
    [effectiveKey, isDirty, pagination],
  );

  function handleDiscard() {
    const action = confirmAction;
    setConfirmState(null);
    if (action === "close") {
      onClose();
    } else if (action === "prev") {
      pagination?.onPrev();
    } else if (action === "next") {
      pagination?.onNext();
    }
  }

  /** The back gesture; Escape is handled below. */
  function handleCancel(e: SyntheticEvent<HTMLDialogElement>) {
    e.preventDefault();
    requestClose();
  }

  // Chrome lets a page stop only the first Escape: after "Keep editing", the next one would close without asking.
  function handleKeyDown(e: KeyboardEvent<HTMLDialogElement>) {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (e.target instanceof HTMLInputElement && e.target.type === "search" && e.target.value) return; // clears the search
    e.preventDefault();
    requestClose();
  }

  function handleMouseDown(e: MouseEvent<HTMLDialogElement>) {
    mouseDownOnBackdropRef.current = e.target === ref.current;
  }

  function handleClick(e: MouseEvent<HTMLDialogElement>) {
    const clickedBackdrop = mouseDownOnBackdropRef.current && e.target === ref.current;
    mouseDownOnBackdropRef.current = false;
    if (clickedBackdrop) {
      requestClose();
    }
  }

  const classes = [
    "dialog",
    variant === "drawer" ? "dialog--drawer" : "",
    wide ? "dialog--wide" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <dialog
      ref={ref}
      className={classes}
      aria-labelledby={titleId}
      onKeyDown={handleKeyDown}
      onCancel={handleCancel}
      // The browser sends "close" a moment after close(). By then the dialog may be open again.
      onClose={(e) => {
        if (!e.currentTarget.open) onClose();
      }}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
    >
      <div className="dialog__head">
        <h2 id={titleId} title={title}>
          {title}
        </h2>
        <div className="dialog__head-actions">
          {variant === "drawer" && pagination && (
            <div className="dialog__pager" aria-label="Record navigation">
              <span className="dialog__pager-count">
                {pagination.index + 1} / {pagination.total}
              </span>
              <button
                type="button"
                className="btn btn--ghost btn--icon"
                onClick={() => requestStep("prev")}
                disabled={pagination.index <= 0}
                aria-label="Previous record"
                title="Previous record"
              >
                <ChevronLeft aria-hidden size={18} />
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--icon"
                onClick={() => requestStep("next")}
                disabled={pagination.index >= pagination.total - 1}
                aria-label="Next record"
                title="Next record"
              >
                <ChevronRight aria-hidden size={18} />
              </button>
            </div>
          )}
          <button type="button" className="btn btn--ghost btn--icon" onClick={requestClose} disabled={preventClose} aria-label="Close">
            <X aria-hidden size={18} />
          </button>
        </div>
      </div>

      {confirmAction && (
        <DirtyBar closing={confirmAction === "close"} onKeep={() => setConfirmState(null)} onDiscard={handleDiscard} />
      )}

      <div ref={bodyRef} className="dialog__body">
        {open && children}
      </div>
    </dialog>
  );
}
