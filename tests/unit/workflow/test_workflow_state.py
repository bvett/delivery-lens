import unittest


from value_stream.workflow import SDLCWorkflow


class TestWorkflowState(unittest.TestCase):

    def test_lt(self):
        self.assertTrue(SDLCWorkflow.WorkflowState.PENDING < SDLCWorkflow.WorkflowState.DELIVERY)
        self.assertFalse(SDLCWorkflow.WorkflowState.PENDING < SDLCWorkflow.WorkflowState.PENDING)

        with self.assertRaises(NotImplementedError):
            _ = SDLCWorkflow.WorkflowState.PENDING < SDLCWorkflow.WorkflowState.SUPPORT_COMPLETE

        stages = [
            SDLCWorkflow.WorkflowState.DEPLOYMENT,
            SDLCWorkflow.WorkflowState.DEPLOYMENT,
            SDLCWorkflow.WorkflowState.QA_COMPLETE,
            SDLCWorkflow.WorkflowState.QA_TESTING,
            SDLCWorkflow.WorkflowState.DEV_COMPLETE,
            SDLCWorkflow.WorkflowState.DEVELOPMENT,
            SDLCWorkflow.WorkflowState.PENDING,
        ]
        for index in range(len(stages) - 1):
            self.assertFalse(stages[index] < stages[index + 1])

    def test_eq(self):
        self.assertFalse(SDLCWorkflow.WorkflowState.PENDING == SDLCWorkflow.WorkflowState.DELIVERY)
        self.assertTrue(SDLCWorkflow.WorkflowState.PENDING == SDLCWorkflow.WorkflowState.PENDING)

        with self.assertRaises(NotImplementedError):
            _ = SDLCWorkflow.WorkflowState.PENDING == SDLCWorkflow.WorkflowState.SUPPORT_COMPLETE

    def test_le(self):
        self.assertTrue(SDLCWorkflow.WorkflowState.PENDING <= SDLCWorkflow.WorkflowState.DELIVERY)
        self.assertTrue(SDLCWorkflow.WorkflowState.PENDING <= SDLCWorkflow.WorkflowState.PENDING)
        self.assertFalse(SDLCWorkflow.WorkflowState.DELIVERY <= SDLCWorkflow.WorkflowState.PENDING)

    def test_gt(self):
        self.assertFalse(SDLCWorkflow.WorkflowState.PENDING > SDLCWorkflow.WorkflowState.DELIVERY)
        self.assertFalse(SDLCWorkflow.WorkflowState.PENDING > SDLCWorkflow.WorkflowState.PENDING)
        self.assertTrue(SDLCWorkflow.WorkflowState.DELIVERY > SDLCWorkflow.WorkflowState.PENDING)
