from src.exceptions import NotFound


class QuestionNotFound(NotFound):
    DETAIL = "Question not found"
