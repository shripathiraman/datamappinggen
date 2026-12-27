import { ChevronsUpDown, CircleUserRound, KeyRound, LogOut, Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { Link } from "react-router";
import { ROLE_LABEL } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { THEME_CHOICES, useThemePref, type ThemePref } from "../theme";

const THEME_ICON: Record<ThemePref, typeof Sun> = { light: Sun, dark: Moon, system: Monitor };

/**
 * US-1202: the bottom of the rail is a disclosure button (name, username, role) that opens a small
 * panel with the Theme choice, My account and Sign out. A disclosure + native radios rather than an ARIA menu:
 * radios keep the current theme announced and arrow keys work for free.
 */
export function UserMenu({ onSignOut }: { onSignOut: () => void }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useThemePref();
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const radioName = `${panelId}-theme`;

  useEffect(() => {
    if (!open) return;
    // Put keyboard users straight on the current choice.
    wrapRef.current?.querySelector<HTMLInputElement>("input[type=radio]:checked")?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && open) {
      e.stopPropagation();
      close(true);
    }
  };
  // Tabbing out of the panel closes it, so it never hangs open behind the focus.
  const onBlur = (e: FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (open && next && !wrapRef.current?.contains(next)) setOpen(false);
  };

  return (
    <div className="rail__me" ref={wrapRef} onKeyDown={onKeyDown} onBlur={onBlur}>
      <button
        ref={buttonRef}
        type="button"
        className="rail__me-btn"
        aria-expanded={open}
        aria-controls={panelId}
        // Closing by click refocuses the button: focus was on a radio inside the panel, and Safari
        // doesn't focus clicked buttons, so it would otherwise drop to <body>.
        onClick={() => (open ? close(true) : setOpen(true))}
        title={user ? `${user.display_name} (${user.username})` : undefined}
      >
        <CircleUserRound aria-hidden size={18} className="rail__avatar" />
        <span className="rail__who">
          <span className="rail__name">{user?.display_name}</span>
          <span className="rail__meta">
            <code>{user?.username}</code> <span className={`role role--${user?.role}`}>{user && ROLE_LABEL[user.role]}</span>
          </span>
        </span>
        <span className="sr-only">, user menu</span>
        <ChevronsUpDown aria-hidden size={16} className="rail__chev" />
      </button>
      <div id={panelId} className="menu" role="group" aria-label="User menu" hidden={!open}>
        <fieldset className="menu__group">
          <legend>Theme</legend>
          {THEME_CHOICES.map(({ value, label }) => {
            const Icon = THEME_ICON[value];
            return (
              <label key={value} className="menu__opt">
                <input type="radio" name={radioName} value={value} checked={theme === value} onChange={() => setTheme(value)} />
                <Icon aria-hidden size={16} />
                <span>{label}</span>
              </label>
            );
          })}
        </fieldset>
        <hr className="menu__sep" />
        <Link to="/account" className="menu__item" onClick={() => setOpen(false)}>
          <KeyRound aria-hidden size={16} />
          My account
        </Link>
        <button type="button" className="menu__item" onClick={onSignOut}>
          <LogOut aria-hidden size={16} />
          Sign out
        </button>
      </div>
    </div>
  );
}
