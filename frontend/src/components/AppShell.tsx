import { Activity, Boxes, FileSpreadsheet, FolderKanban, Network, PanelLeftClose, PanelLeftOpen, Search, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { NavLink, Link, Outlet } from "react-router";
import { useAuth } from "../auth/AuthContext";
import { GlobalSearch } from "./GlobalSearch";
import { UserMenu } from "./UserMenu";

// US-1201: per-browser preference, deliberately not stored on the user account.
export const SIDEBAR_KEY = "dmg.sidebar.collapsed";
const RAIL_ID = "app-rail";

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

export function AppShell() {
  const { isAdmin, signOut } = useAuth();
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";
  // A full page load after sign-out drops all in-memory data and the "return to" deep link,
  // so the next person to sign in on this browser starts clean at the workspace.
  const handleSignOut = () => void signOut().then(() => window.location.assign("/login"));
  return (
    <div className={collapsed ? "shell shell--collapsed" : "shell"}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="rail" id={RAIL_ID}>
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
        </div>
        <nav aria-label="Main" className="rail__nav">
          <NavLink to="/" end className="rail__link">
            <Network aria-hidden size={18} />
            <span className="rail__label">Workspace</span>
          </NavLink>
          <NavLink to="/projects" className="rail__link">
            <FolderKanban aria-hidden size={18} />
            <span className="rail__label">Projects</span>
          </NavLink>
          <NavLink to="/systems" className="rail__link">
            <Boxes aria-hidden size={18} />
            <span className="rail__label">Systems</span>
          </NavLink>
          <NavLink to="/catalogue" className="rail__link">
            <Search aria-hidden size={18} />
            <span className="rail__label">Catalogue</span>
          </NavLink>
          <NavLink to="/import" className="rail__link">
            <FileSpreadsheet aria-hidden size={18} />
            <span className="rail__label">Import</span>
          </NavLink>
          <NavLink to="/impact" className="rail__link">
            <Activity aria-hidden size={18} />
            <span className="rail__label">Impact</span>
          </NavLink>
          {isAdmin && (
            <NavLink to="/users" className="rail__link">
              <Users aria-hidden size={18} />
              <span className="rail__label">Users</span>
            </NavLink>
          )}
        </nav>
        <UserMenu onSignOut={handleSignOut} />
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
