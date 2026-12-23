"""Historical JSON layouts shared by Studio and simulator persistence."""

import hashlib
import json
from typing import Any
from uuid import NAMESPACE_URL, uuid5


def upgrade_result_v1(value: dict[str, Any]) -> dict[str, Any]:
    """Assign stable synthetic IDs to the completed task histories in a v1 result."""
    events = value["metadata"]["event_metadata"]
    if all("task_id" in event for event in events):
        return value

    # V1 appended each completed task's whole history in order, ending at its
    # terminal event. The original UUIDs were private and never serialized.
    serialized = json.dumps(value, sort_keys=True, separators=(",", ":"))
    digest = hashlib.sha256(serialized.encode("utf-8")).hexdigest()
    start = 0
    for index, event in enumerate(events):
        if event["event_type"] != "terminal":
            continue
        history = events[start : index + 1]
        ids = {entry["task_id"] for entry in history if "task_id" in entry}
        if len(ids) > 1:
            raise ValueError("A legacy task history has conflicting IDs.")
        task_id = (
            ids.pop()
            if ids
            else str(uuid5(NAMESPACE_URL, f"delivery-lens/result-v1/{digest}/{start}"))
        )
        for entry in history:
            entry["task_id"] = task_id
        start = index + 1
    if start != len(events):
        raise ValueError("A legacy task history is missing its terminal event.")
    return value


def upgrade_outcome_v1(value: dict[str, Any]) -> dict[str, Any]:
    """Upgrade the nested result on a successful simulator outcome."""
    if value.get("result") is not None:
        value["result"] = upgrade_result_v1(value["result"])
    return value
