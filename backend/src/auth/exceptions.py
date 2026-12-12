from src.auth.constants import INVALID_CREDENTIALS
from src.exceptions import DetailedHTTPException, NotAuthenticated, PermissionDenied


class InvalidCredentials(NotAuthenticated):
    DETAIL = INVALID_CREDENTIALS


class CsrfFailed(PermissionDenied):
    DETAIL = "Missing or invalid CSRF token. Reload the page and try again."


class AdminOnly(PermissionDenied):
    DETAIL = "Only admins can manage users"


class ReadOnlyRole(PermissionDenied):
    DETAIL = "Viewers have read-only access"


__all__ = ["AdminOnly", "CsrfFailed", "DetailedHTTPException", "InvalidCredentials"]
