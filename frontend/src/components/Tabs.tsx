import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

/**
 * WAI-ARIA tabs: arrow keys move between tabs, only the active tab is in the tab order. A panel
 * mounts the first time its tab is opened (so it loads nothing until then) and stays mounted
 * after, so unsaved edits in one tab survive a look at another.
 */
export function Tabs({ label, tabs }: { label: string; tabs: { name: string; panel: ReactNode }[] }) {
  const [active, setActiveTab] = useState(0);
  const [visited, setVisited] = useState<Set<number>>(new Set([0]));
  const setActive = (i: number) => {
    setActiveTab(i);
    setVisited((v) => (v.has(i) ? v : new Set(v).add(i)));
  };
  const base = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  function onKey(e: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    let next: number | undefined;
    if (step) next = (active + step + tabs.length) % tabs.length;
    if (e.key === "Home") next = 0;
    if (e.key === "End") next = tabs.length - 1;
    if (next === undefined) return;
    e.preventDefault();
    setActive(next);
    refs.current[next]?.focus();
  }

  return (
    <div>
      <div role="tablist" aria-label={label} className="tabs" onKeyDown={onKey}>
        {tabs.map((t, i) => (
          <button
            key={t.name}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${i}`}
            aria-selected={i === active}
            aria-controls={`${base}-panel-${i}`}
            tabIndex={i === active ? 0 : -1}
            onClick={() => setActive(i)}
          >
            {t.name}
          </button>
        ))}
      </div>
      {tabs.map((t, i) => (
        <div key={t.name} role="tabpanel" id={`${base}-panel-${i}`} aria-labelledby={`${base}-tab-${i}`} hidden={i !== active}>
          {visited.has(i) && t.panel}
        </div>
      ))}
    </div>
  );
}
