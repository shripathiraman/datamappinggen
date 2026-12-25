from src.auth.constants import INVALID_CREDENTIALS
from src.exceptions import BadRequest, DetailedHTTPException, NotAuthenticated, PermissionDenied


class InvalidCredentials(NotAuthenticated):
    DETAIL = INVALID_CREDENTIALS


class CsrfFailed(PermissionDenied):
    DETAIL = "Missing or invalid CSRF token. Reload the page and try again."


class AdminOnly(PermissionDenied):
    DETAIL = "Only admins can manage users"


class PasswordChangeRequired(PermissionDenied):
    DETAIL = "Choose a new password before you continue"


class WrongCurrentPassword(BadRequest):
    # 400, not 401: the session is fine, and the UI treats a 401 as signed out.
    DETAIL = "Your current password is wrong"


class SamePassword(BadRequest):
    DETAIL = "Choose a password that differs from your current one"


class ReadOnlyRole(PermissionDenied):
    DETAIL = "Viewers have read-only access"


__all__ = ["AdminOnly", "CsrfFailed", "DetailedHTTPException", "InvalidCredentials"]
