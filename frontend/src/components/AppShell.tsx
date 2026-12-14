import { Boxes, FolderKanban, LogOut, Network, Search, Users } from "lucide-react";
import { NavLink, Outlet } from "react-router";
import { ROLE_LABEL } from "../api/types";
import { useAuth } from "../auth/AuthContext";

export function AppShell() {
  const { user, isAdmin, signOut } = useAuth();
  // A full page load after sign-out drops all in-memory data and the "return to" deep link,
  // so the next person to sign in on this browser starts clean at the workspace.
  const handleSignOut = () => void signOut().then(() => window.location.assign("/login"));
  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="rail">
        <div className="rail__brand">
          <Mark />
          <span>DataMappingGen</span>
        </div>
        <nav aria-label="Main" className="rail__nav">
          <NavLink to="/" end className="rail__link">
            <Network aria-hidden size={18} />
            Workspace
          </NavLink>
          <NavLink to="/projects" className="rail__link">
            <FolderKanban aria-hidden size={18} />
            Projects
          </NavLink>
          <NavLink to="/systems" className="rail__link">
            <Boxes aria-hidden size={18} />
            Systems
          </NavLink>
          <NavLink to="/catalogue" className="rail__link">
            <Search aria-hidden size={18} />
            Catalogue
          </NavLink>
          {isAdmin && (
            <NavLink to="/users" className="rail__link">
              <Users aria-hidden size={18} />
              Users
            </NavLink>
          )}
        </nav>
        <div className="rail__me">
          <div className="rail__who">
            <span className="rail__name">{user?.display_name}</span>
            <span className="rail__meta">
              <code>{user?.username}</code> <span className={`role role--${user?.role}`}>{user && ROLE_LABEL[user.role]}</span>
            </span>
          </div>
          <button type="button" className="btn btn--ghost btn--icon" onClick={handleSignOut} aria-label="Sign out" title="Sign out">
            <LogOut aria-hidden size={18} />
          </button>
        </div>
      </header>
      <main id="main" className="main" tabIndex={-1}>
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
