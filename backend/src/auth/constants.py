from enum import StrEnum

SESSION_COOKIE = "dmg_session"
CSRF_COOKIE = "dmg_csrf"
CSRF_HEADER = "X-CSRF-Token"
INVALID_CREDENTIALS = "Invalid username or password"
MIN_PASSWORD_LENGTH = 12


class Role(StrEnum):
    ADMIN = "admin"
    EDITOR = "editor"
    VIEWER = "viewer"

    @property
    def can_write(self) -> bool:
        return self in (Role.ADMIN, Role.EDITOR)


SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
