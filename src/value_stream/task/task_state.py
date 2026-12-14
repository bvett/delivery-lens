from enum import Enum


class TaskState(Enum):
    """Enumerates task workflow states."""

    def __lt__(self, other):
        raise NotImplementedError
