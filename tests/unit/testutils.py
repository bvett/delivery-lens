from dataclasses import dataclass
from uuid import UUID
from value_stream.task import Task, TaskEvent, TaskHistory, TaskState


class TestUtils:

    @classmethod
    def event_times(cls, history: TaskHistory, event: TaskState) -> tuple[float, float]:
        """Returns the most recent start and end times of the event
        Returns as tuple (start_t, end_t)"""

        end_t = None
        start_t = None

        for e in reversed(history.events):
            if e.event == event:
                if e.event_type == TaskEvent.EventType.TERMINAL:
                    start_t = e.time
                    end_t = e.time

                if e.event_type == TaskEvent.EventType.END:
                    end_t = e.time

                if e.event_type == TaskEvent.EventType.START:
                    start_t = e.time

        if (start_t is None) or (end_t is None):
            raise ValueError("Unable to find matching end and start times for event " + str(event))

        return (start_t, end_t)

    @classmethod
    def duration(cls, history: TaskHistory, event: TaskState):
        """Returns the difference between the most recent end and start times for the event.
        Returns 0 for TERMINAL events"""

        start_t, end_t = cls.event_times(history, event)

        return end_t - start_t

    @dataclass
    class ResourceActivity:

        resource: UUID
        time_pair: tuple[float, float]

        @classmethod
        def from_tasks(
            cls, tasks: list[Task], state: TaskState
        ) -> dict[str, list["TestUtils.ResourceActivity"]]:
            result: dict[str, list[TestUtils.ResourceActivity]] = {}

            for task in tasks:
                if task.task_name is None:
                    raise ValueError("task_name cannot be None")

                activities: list[TestUtils.ResourceActivity] = []

                start_t = None

                for event in task.history.events:
                    if event.event != state:
                        continue

                    if event.event_type == TaskEvent.EventType.START:
                        start_t = event.time

                    if event.event_type == TaskEvent.EventType.END:
                        if start_t is None:
                            raise ValueError("END encountered without START")

                        if event.resource_id is None:
                            raise ValueError("resource_id cannot be None")

                        activities.append(
                            TestUtils.ResourceActivity(event.resource_id, (start_t, event.time))
                        )
                        start_t = None

                if start_t is not None:
                    raise ValueError("unable to find matching END event")

                result[task.task_name] = activities

            return result
