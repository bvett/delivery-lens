# Parent class for Developer and Toolchain
from abc import ABC, abstractmethod
from typing import Any, Generator, Optional, ClassVar
import uuid

from pydantic import BaseModel, PrivateAttr
from simpy import Environment, Event, Interrupt, Process, Timeout
from simpy.events import ProcessGenerator

from value_stream.task import TaskState
from value_stream.task import EventStatus, Task, TaskRouter

from .resource_policy import ResourcePolicy
from .resource_tracker import ResourceTracker


class Resource(ABC, BaseModel):
    """Base class for simulation objects that operate on tasks"""

    class ProcessWrapper(Process):
        """SimPy process that retains the tasks being processed."""

        def __init__(self, env: Environment, tasks: list[Task], generator: ProcessGenerator):
            super().__init__(env, generator)
            self.tasks = tasks

    MAX_BACKLOG: ClassVar[int] = 1000

    _idle_t: float = 0
    _id: uuid.UUID = PrivateAttr(default_factory=uuid.uuid4)
    _process: Optional[ProcessWrapper] = None
    _suspended_work: list[Event] = []

    def __hash__(self) -> int:
        return self._id.__hash__()

    @property
    def resource_id(self) -> uuid.UUID:
        return self._id

    @property
    def idle_t(self):
        return self._idle_t

    @idle_t.setter
    def idle_t(self, idle_t: float):
        self._idle_t = idle_t

    def operate(
        self,
        env: Environment,
        tasks: list[Task],
        task_router: TaskRouter,
        policy: ResourcePolicy,
        workflow_state: TaskState,
        tracker: ResourceTracker,
    ) -> Generator[Event, Any, None]:
        """Simulates an action on a task object.

        Args:
            env (Environment): Simulation environment.
            tasks (list[Task]): Tasks to process.
            task_router (TaskRouter): Router for completed tasks.
            policy (ResourcePolicy): Policy used to make simulation decisions.
            workflow_state (TaskState): Workflow state associated with the operation.
            tracker (ResourceTracker): Tracker for resource activity.

        Yields:
            Event: SimPy events yielded while processing tasks.
        """

        for task in tasks:
            task.start(env.now, workflow_state, resource_id=self._id)

        if (self._process is not None) and (not self._process.processed):
            if policy.task_priority(tasks, self._process.tasks) == -1:
                self._process.interrupt()
            else:
                # Check availability and claim the resource in the same SimPy callback.
                yield from self._pause(env)

        while True:
            status = EventStatus.SUCCESS
            self._process = self._create_process(env, tasks)

            start_t = env.now
            try:

                tracker.start_work(workflow_state, env.now - self._idle_t)
                result = yield self._process

                if result is not None:
                    status = result["result"]

            except Interrupt:

                # if do_work is interrupted, wait on a signal that will
                # be triggered once this resource has processed all
                # subsequent interruptions

                interruption_start_t = env.now

                tracker.complete_work(workflow_state, status, elapsed_t=env.now - start_t)

                yield from self._pause(env)

                tracker.interruption(workflow_state, elapsed_t=env.now - interruption_start_t)

                continue

            tracker.complete_work(workflow_state, status, elapsed_t=env.now - start_t)
            self._idle_t = env.now

            for task in tasks:
                task.end(env.now, workflow_state, status=status, resource_id=self._id)

                if status == EventStatus.FAILURE:
                    yield task_router.route(
                        task=task.as_rework(state=workflow_state), status=status
                    )
                else:
                    yield task_router.route(
                        task=task.clear_rework(state=workflow_state), status=status
                    )

            # once work is complete, check for previously interrupted work
            # and trigger resumption
            if self._suspended_work:
                signal = self._suspended_work[-1]
                signal.succeed()

            break

    @abstractmethod
    def do_work(self, env: Environment, tasks: list[Task]) -> Generator[Timeout, Any, None]:
        pass

    def _pause(self, env: Environment) -> Generator[Event, Any, None]:
        """Wait until interrupted work can resume.

        Args:
            env (Environment): Simulation environment.

        Raises:
            RuntimeError: If the number of suspended work signals exceeds the backlog limit.

        Yields:
            Event: SimPy events yielded while waiting for work to resume.
        """
        while True:
            signal = env.event()
            self._suspended_work.append(signal)

            if len(self._suspended_work) > self.MAX_BACKLOG:
                raise RuntimeError("Runaway simulation detected and aborted")

            yield signal

            self._suspended_work.pop()

            if (self._process is not None) and (self._process.target is None):
                break

    def _create_process(self, env: Environment, tasks: list[Task]):
        return Resource.ProcessWrapper(env, tasks, self.do_work(env, tasks))

    def is_busy(self):
        return (self._process is not None and self._process.is_alive) or len(
            self._suspended_work
        ) > 0
