"""Errors raised during API schema inspection, preview, or import."""

from fastapi import status

from src.exceptions import DetailedHTTPException


class InvalidSchemaInput(DetailedHTTPException):
    STATUS_CODE = status.HTTP_422_UNPROCESSABLE_CONTENT
    DETAIL = "Invalid schema input"
