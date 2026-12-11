"""Format handler registry.

Each file type is a ``FormatHandler`` subclass registered with ``@register``. A handler
turns the decompressed bytes of an entry into a JSON-able dict for the browser; the
``viewer`` attribute names the JavaScript viewer module that renders it
(static/js/viewers/<viewer>.js). Adding a new file type means adding one Python module
here and (optionally) one JS viewer — nothing else needs to change.
"""
from __future__ import annotations

import base64
from typing import TYPE_CHECKING, ClassVar

if TYPE_CHECKING:  # pragma: no cover
    from ..game.context import GameContext

_BY_EXT: dict[str, "FormatHandler"] = {}
_BY_NAME: dict[str, "FormatHandler"] = {}
_HANDLERS: list["FormatHandler"] = []


class FormatHandler:
    #: file extensions (lower case, no dot) handled by this class
    exts: ClassVar[tuple[str, ...]] = ()
    #: exact file names handled (takes priority over extensions), lower case
    names: ClassVar[tuple[str, ...]] = ()
    #: id of the JS viewer
    viewer: ClassVar[str] = "hex"
    #: human readable description
    label: ClassVar[str] = "Binary"

    def parse(self, data: bytes, name: str, ctx: "GameContext") -> dict:
        raise NotImplementedError

    def summary(self) -> dict:
        return {"viewer": self.viewer, "label": self.label}


def register(cls):
    inst = cls()
    _HANDLERS.append(inst)
    for e in cls.exts:
        _BY_EXT[e] = inst
    for n in cls.names:
        _BY_NAME[n] = inst
    return cls


def handler_for(name: str) -> FormatHandler:
    low = name.lower()
    if low in _BY_NAME:
        return _BY_NAME[low]
    ext = low.rsplit(".", 1)[-1] if "." in low else ""
    return _BY_EXT.get(ext) or _BY_EXT["*"]


def all_handlers() -> list[FormatHandler]:
    return list(_HANDLERS)


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")
