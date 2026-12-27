import type { ReactNode } from "react";

/** A small button that opens a panel over the page. Escape, a choice of link, or going elsewhere closes it. */
export function DropMenu({ label, summary, children }: { label: string; summary: ReactNode; children: ReactNode }) {
  return (
    <details
      className="drop-menu"
      // It lies over the page, so it closes when the focus or a click goes elsewhere.
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !e.currentTarget.open) return;
        e.preventDefault(); // keeps the highlighted path of a diagram below
        close(e.currentTarget);
      }}
      onClick={(e) => {
        if ((e.target as Element).closest("a")) close(e.currentTarget);
      }}
    >
      <summary className="btn btn--secondary btn--sm">{summary}</summary>
      {/* Can take the focus, so that a click between the items isn't one elsewhere. */}
      <div role="group" aria-label={label} tabIndex={-1}>
        {children}
      </div>
    </details>
  );
}

function close(menu: HTMLDetailsElement) {
  menu.open = false;
  menu.querySelector("summary")!.focus();
}
