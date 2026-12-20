import uuid

from fastapi import APIRouter

from src.auth.dependencies import CurrentUser, DbSession, Writer
from src.questions import service
from src.questions.schemas import QuestionCreate, QuestionOut, QuestionUpdate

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


@router.patch("/questions/{question_id}", response_model=QuestionOut)
async def update_question(
    question_id: uuid.UUID, body: QuestionUpdate, user: Writer, db: DbSession
) -> QuestionOut:
    """US-2101: update a question's answer, text or status. Questions are never deleted."""
    return await service.update_question(db, question_id, body, user.id)
