import { Activity, Boxes, CircleHelp, FileSpreadsheet, FolderKanban, Menu, Network, PanelLeftClose, PanelLeftOpen, Search, Users, Waypoints, X } from "lucide-react";
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from "react";
import { NavLink, Link, Outlet } from "react-router";
import { useAuth } from "../auth/AuthContext";
import { GlobalSearch } from "./GlobalSearch";
import { UserMenu } from "./UserMenu";

// US-1201: per-browser preference, deliberately not stored on the user account.
export const SIDEBAR_KEY = "dmg.sidebar.collapsed";
const RAIL_ID = "app-rail";
const MENU_ID = "app-menu";
// US-2001: must match the `max-width: 900px` media query in app.css.
export const NARROW_QUERY = "(max-width: 900px)";

function readCollapsed() {
  try {
    return window.localStorage.getItem(SIDEBAR_KEY) === "1";
  } catch {
    return false; // storage blocked (privacy mode): just start expanded
  }
}

function useSidebarCollapsed() {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  // Keep other open tabs of this browser in step, so the last toggle anywhere wins.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === SIDEBAR_KEY) setCollapsed(e.newValue === "1");
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const toggle = () =>
    setCollapsed((was) => {
      const next = !was;
      try {
        window.localStorage.setItem(SIDEBAR_KEY, next ? "1" : "0");
      } catch {
        // not persisted, still works for this page view
      }
      return next;
    });
  return [collapsed, toggle] as const;
}

/**
 * US-2001: under 900px the rail is a top bar whose links and user menu fold into one "Menu"
 * disclosure button. Open state only matters on narrow screens; CSS ignores it on wide ones.
 */
function useNarrowMenu() {
  const [open, setOpen] = useState(false);
  // Growing past 900px shows the full rail; don't leave a stale "open" state for the next shrink.
  useEffect(() => {
    const mq = window.matchMedia(NARROW_QUERY);
    const onChange = () => {
      if (!mq.matches) setOpen(false);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return [open, setOpen] as const;
}

export function AppShell() {
  const { canWrite, isAdmin, signOut } = useAuth();
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const [menuOpen, setMenuOpen] = useNarrowMenu();
  const railRef = useRef<HTMLElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!railRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [menuOpen, setMenuOpen]);
  // Escape hides the tooltip of a collapsed link until neither the pointer nor the focus is on it (WCAG 1.4.13).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      for (const link of railRef.current!.querySelectorAll<HTMLElement>(".shell--collapsed .rail__link:is(:hover, :focus-visible)")) {
        e.preventDefault(); // hides only the tooltip
        link.dataset.tipOff = "";
        const left = new AbortController();
        const leave = () => {
          if (link.matches(":hover, :focus-visible")) return;
          delete link.dataset.tipOff;
          left.abort();
        };
        link.addEventListener("pointerleave", leave, left);
        link.addEventListener("blur", leave, left);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Escape closes the menu (after the user menu inside it, which stops its own Escape first).
  const onRailKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && menuOpen) {
      e.preventDefault(); // closes only the menu
      setMenuOpen(false);
      menuBtnRef.current?.focus();
    }
  };
  // Following any link in the rail closes the menu, so the next page isn't hidden behind it.
  const onRailClick = (e: MouseEvent) => {
    if ((e.target as Element).closest("a")) setMenuOpen(false);
  };
  // Tabbing past the last item closes the menu, so it never hangs open over the page behind the focus.
  const onRailBlur = (e: FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (menuOpen && next && !railRef.current?.contains(next)) setMenuOpen(false);
  };

  const shellClass = ["shell", collapsed && "shell--collapsed", menuOpen && "shell--menu-open"].filter(Boolean).join(" ");
  return (
    <div className={shellClass}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="rail" id={RAIL_ID} ref={railRef} onKeyDown={onRailKeyDown} onBlur={onRailBlur} onClick={onRailClick}>
        <div className="rail__top">
          <Link to="/" className="rail__brand" aria-label="DataMappingGen workspace">
            <Mark />
            <span className="rail__brand-name">DataMappingGen</span>
          </Link>
          <button
            type="button"
            className="btn btn--ghost btn--icon rail__toggle"
            onClick={toggleCollapsed}
            aria-expanded={!collapsed}
            aria-controls={RAIL_ID}
            aria-label={toggleLabel}
            title={toggleLabel}
          >
            {collapsed ? <PanelLeftOpen aria-hidden size={18} /> : <PanelLeftClose aria-hidden size={18} />}
          </button>
          <button
            ref={menuBtnRef}
            type="button"
            className="btn btn--ghost rail__menu-btn"
            onClick={() => setMenuOpen((was) => !was)}
            aria-expanded={menuOpen}
            aria-controls={MENU_ID}
          >
            {menuOpen ? <X aria-hidden size={20} /> : <Menu aria-hidden size={20} />}
            Menu
          </button>
        </div>
        <div className="rail__panel" id={MENU_ID}>
          <nav aria-label="Main" className="rail__nav">
            <NavLink to="/" end className="rail__link">
              <Network aria-hidden size={18} />
              <span className="rail__label">Workspace</span>
            </NavLink>
            {/* BUG-231: Viewers can't change anything there. They reach projects from Workspace and links. */}
            {canWrite && (
              <>
                <NavLink to="/projects" className="rail__link">
                  <FolderKanban aria-hidden size={18} />
                  <span className="rail__label">Projects</span>
                </NavLink>
                <NavLink to="/systems" className="rail__link">
                  <Boxes aria-hidden size={18} />
                  <span className="rail__label">Systems</span>
                </NavLink>
              </>
            )}
            <NavLink to="/catalogue" className="rail__link">
              <Search aria-hidden size={18} />
              <span className="rail__label">Catalogue</span>
            </NavLink>
            {canWrite && (
              <NavLink to="/import" className="rail__link">
                <FileSpreadsheet aria-hidden size={18} />
                <span className="rail__label">Import</span>
              </NavLink>
            )}
            <NavLink to="/impact" className="rail__link">
              <Activity aria-hidden size={18} />
              <span className="rail__label">Impact</span>
            </NavLink>
            <NavLink to="/lineage" className="rail__link">
              <Waypoints aria-hidden size={18} />
              <span className="rail__label">Lineage</span>
            </NavLink>
            <NavLink to="/questions" className="rail__link">
              <CircleHelp aria-hidden size={18} />
              <span className="rail__label">Questions</span>
            </NavLink>
            {isAdmin && (
              <NavLink to="/users" className="rail__link">
                <Users aria-hidden size={18} />
                <span className="rail__label">Users</span>
              </NavLink>
            )}
          </nav>
          <UserMenu onSignOut={() => void signOut()} />
        </div>
      </header>
      <main id="main" className="main" tabIndex={-1}>
        <div className="main__topbar">
          <GlobalSearch />
        </div>
        <Outlet />
      </main>
    </div>
  );
}

export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 32 32" aria-hidden>
      <circle cx="9" cy="11" r="3" />
      <circle cx="23" cy="21" r="3" />
      <path d="M12 11h4a3 3 0 0 1 3 3v4a3 3 0 0 0 1 2" />
    </svg>
  );
}
