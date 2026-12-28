from src.exceptions import DetailedHTTPException, NotFound


class QuestionNotFound(NotFound):
    DETAIL = "Question not found"


class InvalidQuestionOwner(DetailedHTTPException):
    STATUS_CODE = 422
    DETAIL = (
        "This person can't answer the question, because they can't edit its project. "
        "Choose someone else, or use Team / other."
    )
