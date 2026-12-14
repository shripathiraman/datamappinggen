"""Parse a full field path such as ``order.items[].sku`` (US-204, ADR-0002 grammar).

Grammar: segments separated by ``.``; a segment is bare (``[A-Za-z0-9_$-]+``) or a
double-quoted string with ``\\"`` and ``\\\\`` escapes; it may end with ``[]``.
Errors name the problem and the 1-based character position, so people can fix the typo.
"""

import re
import unicodedata
from typing import NamedTuple

from src.catalogue.constants import BARE_SEGMENT

_BARE_CHAR = re.compile(BARE_SEGMENT)
NAME_MAX = 256


class Segment(NamedTuple):
    name: str
    is_array: bool


class PathError(ValueError):
    """A path that breaks the grammar; the message is fit to show the user."""


def _bad_char(c: str) -> bool:
    return unicodedata.category(c) in ("Cc", "Zl", "Zp")


def parse_path(text: str) -> list[Segment]:
    path = text.strip()
    if not path:
        raise PathError("Path is empty")
    lead = len(text) - len(text.lstrip())  # positions count from what the user typed
    segments: list[Segment] = []
    i, n = 0, len(path)
    while True:
        start = i
        if i < n and path[i] == '"':
            i += 1
            chars: list[str] = []
            while True:
                if i >= n:
                    raise PathError(f"Quote opened at position {start + 1 + lead} is never closed")
                c = path[i]
                if c == "\\":
                    if i + 1 >= n or path[i + 1] not in '"\\':
                        raise PathError(
                            f'Backslash at position {i + 1 + lead} must be followed by " or \\'
                        )
                    chars.append(path[i + 1])
                    i += 2
                elif c == '"':
                    i += 1
                    break
                else:
                    if _bad_char(c):
                        raise PathError(
                            f"Position {i + 1 + lead} has a line break, tab or control character"
                        )
                    chars.append(c)
                    i += 1
            name = "".join(chars)
            if not name.strip():
                raise PathError(f"Quoted name at position {start + 1 + lead} is empty")
            if name != name.strip():
                raise PathError(
                    f"Quoted name at position {start + 1 + lead} starts or ends with a space"
                )
        else:
            while i < n and _BARE_CHAR.fullmatch(path[i]):
                i += 1
            name = path[start:i]
            if not name:
                if i >= n:
                    raise PathError("Path ends with a dot; add the last name after it")
                c = path[i]
                if c == ".":
                    raise PathError(
                        f"Empty name at position {i + 1 + lead}: "
                        + ("path starts with a dot" if i == 0 else "two dots in a row")
                    )
                if c == "[":
                    raise PathError(f"'[' at position {i + 1 + lead} needs a name before it")
                raise PathError(_unexpected(c, i + lead))
        if len(name) > NAME_MAX:
            raise PathError(
                f"Name at position {start + 1 + lead} is longer than {NAME_MAX} characters"
            )

        is_array = False
        if i < n and path[i] == "[":
            if path[i : i + 2] != "[]":
                if i + 1 < n and "]" in path[i + 1 :]:
                    raise PathError(
                        f"Position {i + 1 + lead}: write arrays as name[] "
                        "with nothing inside the brackets"
                    )
                raise PathError(
                    f"'[' at position {i + 1 + lead} isn't closed; arrays are written as name[]"
                )
            is_array = True
            i += 2
        segments.append(Segment(name, is_array))

        if i >= n:
            return segments
        if path[i] != ".":
            raise PathError(_unexpected(path[i], i + lead))
        i += 1
        if i >= n:
            raise PathError("Path ends with a dot; add the last name after it")


def _unexpected(c: str, i: int) -> str:
    if c == "]":
        return f"']' at position {i + 1} has no matching '['"
    shown = "a space" if c == " " else f"'{c}'"
    return (
        f"{shown[0].upper()}{shown[1:]} at position {i + 1} isn't allowed in a plain name; "
        'wrap the name in double quotes, e.g. "Customer Name"'
    )
