import uuid
from typing import Annotated

from fastapi import APIRouter, Query, Response

from src.auth.dependencies import CurrentUser, DbSession, Writer
from src.rules import service
from src.rules.schemas import RuleCreate, RuleOut, RuleUpdate

router = APIRouter(tags=["rules"])


@router.get("/projects/{project_id}/rules", response_model=list[RuleOut])
async def list_rules(project_id: uuid.UUID, _: CurrentUser, db: DbSession) -> list[RuleOut]:
    """US-1701: the project's reusable rules. Another project's rules never show."""
    return await service.to_out(db, await service.list_rules(db, project_id))


@router.post(
    "/projects/{project_id}/rules",
    response_model=RuleOut,
    status_code=201,
    responses={409: {"description": "The name is taken in this project"}},
)
async def create_rule(project_id: uuid.UUID, body: RuleCreate, _: Writer, db: DbSession) -> RuleOut:
    return (await service.to_out(db, [await service.create_rule(db, project_id, body)]))[0]


@router.patch(
    "/rules/{rule_id}",
    response_model=RuleOut,
    responses={
        409: {
            "description": "The name is taken, or mappings use the rule and confirm isn't their "
            "count; detail lists them"
        }
    },
)
async def update_rule(
    rule_id: uuid.UUID,
    body: RuleUpdate,
    _: Writer,
    db: DbSession,
    confirm: Annotated[
        int | None,
        Query(ge=0, description="How many mappings the user agreed to change with the rule."),
    ] = None,
) -> RuleOut:
    """Changes the rule and the text of every mapping that uses it."""
    rule = await service.update_rule(db, rule_id, body, confirm=confirm)
    return (await service.to_out(db, [rule]))[0]


@router.delete(
    "/rules/{rule_id}",
    status_code=204,
    responses={409: {"description": "Mappings use the rule; detail lists them"}},
)
async def delete_rule(rule_id: uuid.UUID, _: Writer, db: DbSession) -> Response:
    await service.delete_rule(db, rule_id)
    return Response(status_code=204)
