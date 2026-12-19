from typing import Iterator, Optional
import itertools
import random
from uuid import UUID
from simpy import Environment, Event, Store
from simpy.resources.store import StoreGet

from value_stream.task import TaskState
from value_stream.resources import Resource, ResourceTracker, ResourcePool, PooledResource
from value_stream.task import Task

from .assignment_strategy import AssignmentStrategy
from .workflow_policy import WorkflowPolicy


class PoolManager:
    """Allocates and releases resources for workflow tasks."""

    def __init__(
        self,
        env: Environment,
        resources: Iterator[Resource],
        policy: WorkflowPolicy,
        tracker: ResourceTracker,
    ) -> None:
        """Configure the resource pool and assignment policy.

        Args:
            env (Environment): Simulation environment.
            resources (Iterator[Resource]): Resources managed by the pool.
            policy (WorkflowPolicy): Policy used to make simulation decisions.
            tracker (ResourceTracker): Tracker for resource activity.
        """
        self.policy = policy
        self._tracker = tracker

        self._env = env
        self._resource_pool = Store(self._env)

        self._task_owners: dict[UUID, Resource] = {}

        # used for enabling a random item to be chosen from an iterator
        self._resources_as_list: Optional[list[Resource]] = None

        self.resources = resources

        self._registered_resources: dict[Resource, None] = {}

        self._cyclic_support_delegator = itertools.cycle(self.resources)

    def request(self, workflow_state: TaskState, tasks: list[Task]) -> Event:
        """Request a resource for the queued tasks.

        Args:
            workflow_state (TaskState): Workflow state associated with the operation.
            tasks (list[Task]): Tasks to process.

        Raises:
            ValueError: If no owner is registered for an owner-assigned task.

        Returns:
            Resource | StoreGet: A selected resource or a StoreGet event for the next
                available resource.
        """
        strategy = self.policy.support_assignment_strategy(tasks)

        def direct_assignment(r: Resource) -> Event:

            # Remove from pool if present to block duplicate assignment via NEXT_AVAILABLE
            if r in self._resource_pool.items:
                self._resource_pool.items.remove(r)

            return Event(self._env).succeed(r)

        match strategy:
            case AssignmentStrategy.CYCLIC:
                resource = next(self._cyclic_support_delegator)
                if resource not in self._registered_resources:
                    self._tracker.register(workflow_state)
                    self._registered_resources[resource] = None

                return direct_assignment(resource)

            case AssignmentStrategy.RANDOM:
                # realistically, if resources are unlimited, then just get next
                if isinstance(self.resources, ResourcePool) and (self.resources.limit is None):
                    resource = next(self.resources)
                else:
                    if self._resources_as_list is None:
                        self._resources_as_list = list(self._registered_resources)
                        self._resources_as_list.extend(list(self.resources))
                    resource = random.choice(self._resources_as_list)

                if resource not in self._registered_resources:
                    self._tracker.register(workflow_state)
                    self._registered_resources[resource] = None

                return direct_assignment(resource)

            case AssignmentStrategy.OWNER:
                task = tasks[0]

                if task.task_id in self._task_owners:
                    owner: Resource = self._task_owners[task.task_id]

                    # avoid direct assignment to commodity resources.
                    if not isinstance(owner, PooledResource):
                        return direct_assignment(owner)

        # default to AssignmentStrategy.NEXT_AVAILABLE:

        if len(self._resource_pool.items) == 0:

            resource = next(self.resources, None)

            if resource is not None:
                resource.idle_t = self._env.now
                self._resource_pool.put(resource)

                if resource not in self._registered_resources:
                    self._tracker.register(workflow_state)
                    self._registered_resources[resource] = None

        result = self._resource_pool.get()

        def record_owner(event: StoreGet):
            resource: Optional[Resource] = event.value

            if resource is not None:
                for task in tasks:
                    self._task_owners[task.task_id] = resource

        result.callbacks = [record_owner]
        return result

    def release(self, resource: Resource) -> Event:
        """Release a resource back to the pool.

        Args:
            resource (Resource): Resource to return to the pool.

        Returns:
            StorePut: StorePut event scheduled when the resource returns to the pool.
        """
        if not resource.is_busy():
            resource.idle_t = self._env.now
            if resource not in self._resource_pool.items:
                return self._resource_pool.put(resource)

        return Event(self._env).succeed()
