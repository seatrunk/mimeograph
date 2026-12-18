from app.shared.text import label

from .doubler import doubler


def double(value: int) -> str:
    return label("double", doubler(value))
