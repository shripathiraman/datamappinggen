from src.exceptions import DetailedHTTPException


class PasswordRequired(DetailedHTTPException):
    STATUS_CODE = 422
    DETAIL = "A password is required because this connection does not save one"


class DiscoveryConnectionFailed(DetailedHTTPException):
    STATUS_CODE = 422
    DETAIL = "Could not connect to database"
