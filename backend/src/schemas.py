"""Shared Pydantic base model."""

from pydantic import BaseModel, ConfigDict


class CustomModel(BaseModel):
    model_config = ConfigDict(from_attributes=True, str_strip_whitespace=True)
