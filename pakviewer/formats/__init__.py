"""File format handlers. Importing this package registers all built-in handlers.

To add a format: create a module with a ``@register``-decorated ``FormatHandler`` subclass
and import it below.
"""
from . import generic, sprite, tmp, audio, movie, save  # noqa: F401
from .registry import all_handlers, handler_for  # noqa: F401
