import uuid

from fastapi import APIRouter, Response

from src.access import members
from src.access.schemas import MemberIn, MemberOut
from src.access.service import require_owner
from src.auth.dependencies import Admin, CurrentUser, DbSession, Writer

router = APIRouter(tags=["access"])

_MEMBER = "/projects/{project_id}/members/{user_id}"
_SHARE = "/systems/{system_id}/projects/{project_id}"


@router.get("/projects/{project_id}/members", response_model=list[MemberOut])
async def list_members(project_id: uuid.UUID, _: CurrentUser, db: DbSession) -> list[MemberOut]:
    """US-903: who can open the project, besides admins and people with "All projects"."""
    return await members.list_members(db, project_id)


@router.put(_MEMBER, response_model=list[MemberOut])
async def set_member(
    project_id: uuid.UUID, user_id: uuid.UUID, body: MemberIn, _: Writer, db: DbSession
) -> list[MemberOut]:
    """Adds someone to the project or changes their role; Owners and admins only."""
    await require_owner(db, project_id)
    return await members.set_member(db, project_id, user_id, body.role)


@router.delete(_MEMBER, status_code=204)
async def remove_member(
    project_id: uuid.UUID, user_id: uuid.UUID, _: Writer, db: DbSession
) -> Response:
    await require_owner(db, project_id)
    await members.remove_member(db, project_id, user_id)
    return Response(status_code=204)


@router.put(_SHARE, status_code=204)
async def share_system(
    system_id: uuid.UUID, project_id: uuid.UUID, _: Admin, db: DbSession
) -> Response:
    """US-903: the project's members can then see and use the system."""
    await members.share_system(db, project_id, system_id)
    return Response(status_code=204)


@router.delete(
    _SHARE,
    status_code=204,
    responses={409: {"description": "A flow or reusable lookup of the project uses the system"}},
)
async def stop_sharing_system(
    system_id: uuid.UUID, project_id: uuid.UUID, _: Admin, db: DbSession
) -> Response:
    await members.stop_sharing(db, project_id, system_id)
    return Response(status_code=204)
