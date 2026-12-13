import uuid
from typing import Annotated

from fastapi import APIRouter, Depends

from src.auth.dependencies import Admin, DbSession, current_session
from src.auth.models import UserSession
from src.users import service
from src.users.schemas import PasswordReset, UserCreate, UserOut, UserUpdate

router = APIRouter(prefix="/users", tags=["users"])


@router.get("", response_model=list[UserOut])
async def list_users(_: Admin, db: DbSession) -> list[UserOut]:
    return await service.to_out(db, await service.list_users(db))


@router.post("", response_model=UserOut, status_code=201)
async def create_user(body: UserCreate, _: Admin, db: DbSession) -> UserOut:
    return (await service.to_out(db, [await service.create_user(db, body)]))[0]


@router.get("/{user_id}", response_model=UserOut)
async def get_user(user_id: uuid.UUID, _: Admin, db: DbSession) -> UserOut:
    return (await service.to_out(db, [await service.get_user(db, user_id)]))[0]


@router.patch("/{user_id}", response_model=UserOut)
async def update_user(user_id: uuid.UUID, body: UserUpdate, actor: Admin, db: DbSession) -> UserOut:
    user = await service.update_user(db, actor, user_id, body)
    return (await service.to_out(db, [user]))[0]


@router.post("/{user_id}/reset-password", response_model=UserOut)
async def reset_password(
    user_id: uuid.UUID,
    body: PasswordReset,
    actor: Admin,
    session: Annotated[UserSession, Depends(current_session)],
    db: DbSession,
) -> UserOut:
    keep = session.id if actor.id == user_id else None
    user = await service.reset_password(db, user_id, body.password, keep_session_id=keep)
    return (await service.to_out(db, [user]))[0]
