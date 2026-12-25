from typing import Annotated

from fastapi import APIRouter, Cookie, Depends, Response, status

from src.auth import service
from src.auth.config import auth_settings
from src.auth.constants import CSRF_COOKIE, SESSION_COOKIE
from src.auth.dependencies import DbSession, SignedInUser, current_session
from src.auth.exceptions import InvalidCredentials
from src.auth.models import UserSession
from src.auth.schemas import LoginRequest, PasswordChange, Principal

router = APIRouter(prefix="/auth", tags=["auth"])


def _set_cookies(response: Response, token: str, csrf: str) -> None:
    max_age = auth_settings.SESSION_MAX_DAYS * 24 * 3600
    common = {"secure": auth_settings.COOKIE_SECURE, "samesite": "lax", "path": "/"}
    response.set_cookie(SESSION_COOKIE, token, max_age=max_age, httponly=True, **common)
    # Readable by the SPA so it can echo it in the X-CSRF-Token header.
    response.set_cookie(CSRF_COOKIE, csrf, max_age=max_age, httponly=False, **common)


def _clear_cookies(response: Response) -> None:
    for name in (SESSION_COOKIE, CSRF_COOKIE):
        response.delete_cookie(name, path="/")


@router.post("/login", response_model=Principal)
async def login(body: LoginRequest, response: Response, db: DbSession) -> Principal:
    user = await service.authenticate(db, body.username, body.password)
    if user is None:
        raise InvalidCredentials()
    token, session = await service.create_session(db, user)
    _set_cookies(response, token, session.csrf_token)
    return Principal.model_validate(user)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    response: Response,
    db: DbSession,
    _session: Annotated[UserSession, Depends(current_session)],
    token: Annotated[str | None, Cookie(alias=SESSION_COOKIE)] = None,
) -> None:
    if token:
        await service.end_session(db, token)
    _clear_cookies(response)


@router.get("/me", response_model=Principal)
async def me(user: SignedInUser) -> Principal:
    return user


@router.post("/change-password", response_model=Principal)
async def change_password(
    body: PasswordChange,
    session: Annotated[UserSession, Depends(current_session)],
    db: DbSession,
) -> Principal:
    user = await service.change_password(db, session, body.current_password, body.new_password)
    return Principal.model_validate(user)
