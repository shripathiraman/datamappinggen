from src.imports.templates import TemplateKind
from src.schemas import CustomModel


class TemplateColumnOut(CustomModel):
    name: str
    required: bool
    description: str
    example: str
    choices: list[str]


class TemplateOut(CustomModel):
    kind: TemplateKind
    title: str
    summary: str
    xlsx_url: str
    csv_url: str
    columns: list[TemplateColumnOut]
