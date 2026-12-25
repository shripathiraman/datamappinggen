"""Auth dependencies. Every non-public route depends on ``current_user``."""

import hmac
from typing import Annotated

from fastapi import Cookie, Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import current_actor_id
from src.auth import service
from src.auth.constants import CSRF_HEADER, SAFE_METHODS, SESSION_COOKIE, Role
from src.auth.exceptions import AdminOnly, CsrfFailed, PasswordChangeRequired, ReadOnlyRole
from src.auth.models import UserSession
from src.auth.schemas import Principal
from src.database import get_db
from src.exceptions import NotAuthenticated

DbSession = Annotated[AsyncSession, Depends(get_db)]


async def _session_and_principal(
    request: Request,
    db: DbSession,
    token: Annotated[str | None, Cookie(alias=SESSION_COOKIE)] = None,
) -> tuple[UserSession, Principal]:
    if not token:
        raise NotAuthenticated()
    resolved = await service.resolve_session(db, token)
    if resolved is None:
        raise NotAuthenticated()
    session, user = resolved
    # Double-submit CSRF check on every state-changing request (ADR-0004). The header must
    # match the token bound to this server-side session, not just the cookie.
    if request.method not in SAFE_METHODS:
        sent = request.headers.get(CSRF_HEADER, "")
        if not hmac.compare_digest(sent, session.csrf_token):
            raise CsrfFailed()
    principal = Principal(
        id=user.id,
        username=user.username,
        display_name=user.display_name,
        role=Role(user.role),
        must_change_password=user.must_change_password,
    )
    current_actor_id.set(principal.id)
    return session, principal


async def current_session(
    pair: Annotated[tuple[UserSession, Principal], Depends(_session_and_principal)],
) -> UserSession:
    return pair[0]


async def signed_in_user(
    pair: Annotated[tuple[UserSession, Principal], Depends(_session_and_principal)],
) -> Principal:
    """Also lets in someone who still has a temporary password (US-905). Only for the routes
    they need to replace it; everything else uses ``current_user``."""
    return pair[1]


SignedInUser = Annotated[Principal, Depends(signed_in_user)]


async def current_user(user: SignedInUser) -> Principal:
    if user.must_change_password:
        raise PasswordChangeRequired()
    return user


CurrentUser = Annotated[Principal, Depends(current_user)]


async def require_writer(user: CurrentUser) -> Principal:
    """Use on every create/update/delete/import/discovery route. Viewers get 403."""
    if not user.can_write:
        raise ReadOnlyRole()
    return user


async def require_admin(user: CurrentUser) -> Principal:
    if user.role != Role.ADMIN:
        raise AdminOnly()
    return user


Writer = Annotated[Principal, Depends(require_writer)]
Admin = Annotated[Principal, Depends(require_admin)]
