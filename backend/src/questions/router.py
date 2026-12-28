import uuid

from fastapi import APIRouter

from src.access.schemas import PersonOut
from src.auth.dependencies import CurrentUser, DbSession, Writer
from src.questions import service
from src.questions.constants import QuestionStatus
from src.questions.schemas import GlobalQuestionList, QuestionCreate, QuestionOut, QuestionUpdate

router = APIRouter(tags=["questions"])


@router.get("/mappings/{mapping_id}/questions", response_model=list[QuestionOut])
async def list_mapping_questions(
    mapping_id: uuid.UUID, _: CurrentUser, db: DbSession
) -> list[QuestionOut]:
    """US-2101: list all questions (open and historical) for a mapping row."""
    return await service.list_mapping_questions(db, mapping_id)


@router.post("/mappings/{mapping_id}/questions", response_model=QuestionOut, status_code=201)
async def create_mapping_question(
    mapping_id: uuid.UUID, body: QuestionCreate, user: Writer, db: DbSession
) -> QuestionOut:
    """US-2101: ask a new question on a mapping row."""
    return await service.create_mapping_question(db, mapping_id, body, user.id)


@router.post(
    "/flows/{flow_id}/hops/{source_node_id}/{target_node_id}/targets/{target_field_id}/questions",
    response_model=QuestionOut,
    status_code=201,
)
async def create_row_question(
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    target_field_id: uuid.UUID,
    body: QuestionCreate,
    user: Writer,
    db: DbSession,
) -> QuestionOut:
    """Ask about a hop's target field, even one with no mapping yet (it gets a placeholder)."""
    return await service.create_row_question(
        db, flow_id, source_node_id, target_node_id, target_field_id, body, user.id
    )


@router.get("/flows/{flow_id}/questions", response_model=list[QuestionOut])
async def list_flow_questions(
    flow_id: uuid.UUID, _: CurrentUser, db: DbSession
) -> list[QuestionOut]:
    """US-2102: list all flow-level questions."""
    return await service.list_flow_questions(db, flow_id)


@router.post("/flows/{flow_id}/questions", response_model=QuestionOut, status_code=201)
async def create_flow_question(
    flow_id: uuid.UUID, body: QuestionCreate, user: Writer, db: DbSession
) -> QuestionOut:
    """US-2102: ask a new question about a whole flow."""
    return await service.create_flow_question(db, flow_id, body, user.id)


@router.get(
    "/flows/{flow_id}/hops/{source_node_id}/{target_node_id}/questions",
    response_model=list[QuestionOut],
)
async def list_hop_questions(
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    _: CurrentUser,
    db: DbSession,
) -> list[QuestionOut]:
    """US-2102: list all questions attached to a hop."""
    return await service.list_hop_questions(db, flow_id, source_node_id, target_node_id)


@router.post(
    "/flows/{flow_id}/hops/{source_node_id}/{target_node_id}/questions",
    response_model=QuestionOut,
    status_code=201,
)
async def create_hop_question(
    flow_id: uuid.UUID,
    source_node_id: uuid.UUID,
    target_node_id: uuid.UUID,
    body: QuestionCreate,
    user: Writer,
    db: DbSession,
) -> QuestionOut:
    """US-2102: ask a new question about a hop."""
    return await service.create_hop_question(
        db, flow_id, source_node_id, target_node_id, body, user.id
    )


@router.get("/fields/{field_id}/questions", response_model=list[QuestionOut])
async def list_field_questions(
    field_id: uuid.UUID, _: CurrentUser, db: DbSession
) -> list[QuestionOut]:
    """US-2102: list all questions attached to a catalogue field."""
    return await service.list_field_questions(db, field_id)


@router.post("/fields/{field_id}/questions", response_model=QuestionOut, status_code=201)
async def create_field_question(
    field_id: uuid.UUID, body: QuestionCreate, user: Writer, db: DbSession
) -> QuestionOut:
    """US-2102: ask a new question about a catalogue field."""
    return await service.create_field_question(db, field_id, body, user.id)


@router.get("/datasets/{dataset_id}/questions", response_model=list[QuestionOut])
async def list_dataset_questions(
    dataset_id: uuid.UUID, _: CurrentUser, db: DbSession
) -> list[QuestionOut]:
    """US-2102: list all questions attached to a catalogue dataset."""
    return await service.list_dataset_questions(db, dataset_id)


@router.post("/datasets/{dataset_id}/questions", response_model=QuestionOut, status_code=201)
async def create_dataset_question(
    dataset_id: uuid.UUID, body: QuestionCreate, user: Writer, db: DbSession
) -> QuestionOut:
    """US-2102: ask a new question about a catalogue dataset."""
    return await service.create_dataset_question(db, dataset_id, body, user.id)


@router.get("/questions", response_model=GlobalQuestionList)
async def list_all_questions(
    _: CurrentUser,
    db: DbSession,
    project_id: uuid.UUID | None = None,
    flow_id: uuid.UUID | None = None,
    system_id: uuid.UUID | None = None,
    owner: str | None = None,
    owner_user_id: uuid.UUID | None = None,
    status: QuestionStatus | None = None,
    unresolved: bool = False,
) -> GlobalQuestionList:
    """US-2105: list questions across the workspace with optional filters (at most 500,
    unresolved and overdue first; ``truncated`` says more matched)."""
    return await service.list_all_questions(
        db,
        project_id=project_id,
        flow_id=flow_id,
        system_id=system_id,
        owner=owner,
        owner_user_id=owner_user_id,
        status=status,
        unresolved=unresolved,
    )


@router.get("/questions/owners", response_model=list[PersonOut])
async def list_owner_options(
    _: CurrentUser,
    db: DbSession,
    mapping_id: uuid.UUID | None = None,
    flow_id: uuid.UUID | None = None,
    field_id: uuid.UUID | None = None,
    dataset_id: uuid.UUID | None = None,
) -> list[PersonOut]:
    """US-2103: active people. With the id of what a question is about, only those who can
    answer it, so who can own it (BUG-234)."""
    return await service.list_owner_options(
        db, mapping_id=mapping_id, flow_id=flow_id, field_id=field_id, dataset_id=dataset_id
    )


@router.patch("/questions/{question_id}", response_model=QuestionOut)
async def update_question(
    question_id: uuid.UUID, body: QuestionUpdate, user: Writer, db: DbSession
) -> QuestionOut:
    """US-2101: update a question's answer, text or status. Questions are never deleted."""
    return await service.update_question(db, question_id, body, user.id)
