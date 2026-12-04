import unittest

from simpy import Environment, Store

from value_stream.workflow import SDLCWorkflow
from value_stream.resources import Resource, NoOpResourceTracker
from value_stream.simulation import DefaultSimulationPolicy
from value_stream.task import EventStatus, Task, StatusRouter


class TestResource(unittest.TestCase):
    def setUp(self):
        self.task = Task(initial_value=2.0, story_points=1.0)
        self.env = Environment()
        self.tracker = NoOpResourceTracker()
        self.target = Store(self.env)
        self.target_for_failures = Store(self.env)

        self.task_router = StatusRouter(on_success=self.target, on_failure=self.target_for_failures)
        self.policy = DefaultSimulationPolicy()

    def run_and_assert(self, resource: Resource, expected_status: EventStatus):

        self.env.process(
            resource.operate(
                env=self.env,
                tasks=[self.task],
                task_router=self.task_router,
                policy=self.policy,
                tracker=self.tracker,
                workflow_state=SDLCWorkflow.WorkflowState.DEVELOPMENT,
            )
        )
        self.env.run()

        self.assertEqual(self.env.now, 1.0)
        self.assertEqual(len(self.task.history.events), 2)
        self.assertEqual(self.task.history.events[1].status, expected_status)

    def test_default_result(self):
        resource = DefaultQAResource()
        self.run_and_assert(resource, EventStatus.SUCCESS)
        self.assertEqual(len(self.target.items), 1)
        self.assertEqual(len(self.target_for_failures.items), 0)

    def test_successful_result(self):
        resource = SuccessQAResource()
        self.run_and_assert(resource, EventStatus.SUCCESS)
        self.assertEqual(len(self.target.items), 1)
        self.assertEqual(len(self.target_for_failures.items), 0)

    def test_failed_resource(self):
        resource = FailureQAResource()
        self.run_and_assert(resource, EventStatus.FAILURE)
        self.assertEqual(len(self.target.items), 0)
        self.assertEqual(len(self.target_for_failures.items), 1)

    def test_waiting_work_claims_resource_before_same_time_arrival(self):
        resource = SuccessQAResource()
        waiting = Task(initial_value=1.0, story_points=2.0)
        arriving = Task(initial_value=1.0, story_points=1.0)

        def start(task):
            return self.env.process(
                resource.operate(
                    env=self.env,
                    tasks=[task],
                    task_router=self.task_router,
                    policy=self.policy,
                    tracker=self.tracker,
                    workflow_state=SDLCWorkflow.WorkflowState.DEVELOPMENT,
                )
            )

        first = start(self.task)
        start(waiting)

        def submit_after_first():
            yield first
            yield start(arriving)

        self.env.process(submit_after_first())
        self.env.run()

        self.assertEqual(self.target.items, [self.task, waiting, arriving])
        self.assertEqual(self.env.now, 4.0)

    def test_resource_id(self):
        resource_1 = SuccessQAResource()
        self.assertIsNotNone(resource_1.resource_id)

        resource_2 = SuccessQAResource()
        self.assertNotEqual(resource_1.resource_id, resource_2.resource_id)


class DefaultQAResource(Resource):

    def do_work(self, env: Environment, tasks: list[Task]):
        work = env.timeout(tasks[0].story_points)
        yield work
        return work.value


class SuccessQAResource(Resource):

    def do_work(self, env: Environment, tasks: list[Task]):
        work = env.timeout(tasks[0].story_points, value={"result": EventStatus.SUCCESS})
        yield work
        return work.value


class FailureQAResource(Resource):

    def do_work(self, env: Environment, tasks: list[Task]):
        work = env.timeout(tasks[0].story_points, value={"result": EventStatus.FAILURE})
        yield work
        return work.value
