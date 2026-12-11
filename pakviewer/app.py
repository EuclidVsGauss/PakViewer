"""Flask application factory.

Server-side modules are plain Flask blueprints listed in ``BLUEPRINTS``; each one exposes a
``bp`` attribute. New functionality = new blueprint module + entry in this list (or pass
``extra_blueprints`` to ``create_app``).
"""
from __future__ import annotations

import importlib
import os

from flask import Flask, render_template

from . import formats  # noqa: F401  (registers handlers)
from . import native
from .archive.pak import Archive
from .game.context import GameContext

BLUEPRINTS = [
    "pakviewer.web.api_core",
    "pakviewer.web.api_media",
    "pakviewer.web.api_smart",
    "pakviewer.web.api_editor",
]


class State:
    """Shared server state, available as ``current_app.extensions['pakviewer']``."""

    def __init__(self, game_dir: str, enabled: list[str] | None, workspace: str, cache_dir: str):
        self.game_dir = game_dir
        self.workspace = workspace
        self.cache_dir = cache_dir
        self.use_workspace = True
        os.makedirs(workspace, exist_ok=True)
        os.makedirs(cache_dir, exist_ok=True)
        self.archive = Archive(game_dir, enabled, workspace)
        self.ctx = GameContext(self.archive)

    def reload(self, enabled: list[str] | None = None, use_workspace: bool | None = None):
        if use_workspace is not None:
            self.use_workspace = use_workspace
            self.archive.workspace = self.workspace if use_workspace else None
        self.archive.reload(enabled if enabled is not None else self.archive.enabled)
        self.ctx.invalidate()


def create_app(game_dir: str, enabled: list[str] | None = None, workspace: str | None = None,
               cache_dir: str | None = None, extra_blueprints: list[str] | None = None) -> Flask:
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    workspace = workspace or os.path.join(root, "workspace")
    cache_dir = cache_dir or os.path.join(root, ".cache")
    native.get_lib(cache_dir)

    app = Flask(__name__)
    app.config["JSON_SORT_KEYS"] = False
    app.json.sort_keys = False  # Flask >= 2.3 ignores JSON_SORT_KEYS; keep struct field order
    app.config["MAX_CONTENT_LENGTH"] = 256 * 1024 * 1024
    app.extensions["pakviewer"] = State(game_dir, enabled, workspace, cache_dir)

    for mod in BLUEPRINTS + list(extra_blueprints or []):
        app.register_blueprint(importlib.import_module(mod).bp)

    @app.get("/")
    def index():
        return render_template("index.html")

    return app
