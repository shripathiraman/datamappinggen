from src.exceptions import DetailedHTTPException, NotFound


class QuestionNotFound(NotFound):
    DETAIL = "Question not found"


class InvalidQuestionOwner(DetailedHTTPException):
    STATUS_CODE = 422
    DETAIL = "Owner user not found"
