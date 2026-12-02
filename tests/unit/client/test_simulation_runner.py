import unittest
import os
from unittest.mock import patch
from tqdm import tqdm
from value_stream.client import SimulationRunner
from value_stream.resources import QATester, Toolchain
from value_stream.simulation import ModelFactory
from value_stream.simulation import DefaultSimulationPolicy
from value_stream.factory import DeveloperFactory, TaskFactory

# pylint:disable=missing-class-docstring,missing-function-docstring


class TestSimulationRunner(unittest.TestCase):

    @patch("value_stream.client.simulation_runner.WebSimulationClient.execute")
    def test_all(self, mock_client_execute):

        NUM_TASKS = 10
        NUM_DEVELOPERS = 2
        MAX_CADENCE = 5
        SUPPORT_INTERVAL = 4

        simulation_runner = SimulationRunner(service_url="http://example.test")

        teams = [DeveloperFactory.create(count=NUM_DEVELOPERS, efficiency=1.0)]

        qa_tester_pool = QATester.create_pool(limit=1)
        toolchain_pool = Toolchain.create_pool(limit=2, deployment_duration=0.25)

        models = ModelFactory.create(
            teams=teams,
            deployment_cadences=range(MAX_CADENCE, -1, -1),
            qa_testers=qa_tester_pool,
            toolchain_pool=toolchain_pool,
            support_intervals=[SUPPORT_INTERVAL],
        )

        tasks = TaskFactory(initial_value=1, depreciation_rate=0, story_points=1.0).create(
            count=NUM_TASKS
        )

        with tqdm(total=len(models)) as pbar:
            _ = simulation_runner.execute(tasks=tasks, models=models, pbar=pbar)

        self.assertEqual(mock_client_execute.call_count, 1)
        submitted_models = list(mock_client_execute.call_args.kwargs["models"])
        self.assertEqual(len(submitted_models), len(models))
        simulation_runner.close()

    @patch.dict(os.environ, {"DELIVERY_LENS_SIMULATOR_URL": "http://remote.example"})
    @patch(
        "value_stream.client.simulation_runner.acquire_local_service",
        side_effect=AssertionError("local service should not start"),
    )
    def test_environment_url_uses_remote_client(self, _local_service):
        with SimulationRunner() as runner:
            self.assertEqual(runner.client.service_url, "http://remote.example")

    def test_unsupported_policy_and_closed_runner_are_explicit(self):
        class OtherPolicy(DefaultSimulationPolicy):
            pass

        runner = SimulationRunner(service_url="http://example.test")
        with self.assertRaisesRegex(ValueError, "DefaultSimulationPolicy"):
            runner.execute(tasks=[], models=[], policy=OtherPolicy())
        runner.close()
        with self.assertRaisesRegex(RuntimeError, "closed"):
            runner.execute(tasks=[], models=[])
