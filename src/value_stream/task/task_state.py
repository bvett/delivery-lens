from enum import Enum
from functools import total_ordering


@total_ordering
class TaskState(Enum):
    """Enumerates task workflow states."""

    def __lt__(self, other):
        raise NotImplementedError

    def __eq__(self, other):
        raise NotImplementedError

    def __hash__(self):
        return hash((self.value))
