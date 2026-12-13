"""Shared Pydantic base model."""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, StringConstraints


class CustomModel(BaseModel):
    # No str_strip_whitespace: it would also strip passwords. Name-like fields use Name below.
    model_config = ConfigDict(from_attributes=True)


Name = Annotated[str, StringConstraints(strip_whitespace=True)]
