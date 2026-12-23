import type { Run, ResultView, Outcome, TaskEventData } from "./types";

export type Detail = { run: Run; outcome: Outcome; view: ResultView };

export type CadenceKey = { runId: string; runName: string; interval: number };

export const workflowStageLabels: [string, string][] = [
  ["pending", "Waiting for Development"],
  ["development", "Development"],
  ["dev_complete", "Waiting for QA"],
  ["qa_testing", "QA Testing"],
  ["qa_complete", "Waiting for Deployment"],
  ["deployment", "Deployment"],
  ["delivery", "Delivery"],
  ["support_complete", "Support Complete"],
];
export const workflowStageLabelMap: Map<string, string> = new Map();

for (const l of workflowStageLabels) {
  workflowStageLabelMap.set(l[0], l[1]);
}

/* keyStore and getGroupKey manage object references that
     enable map indexing by multiple properties
  */

export type GroupKey = { stage: string; isRework: boolean };
const keyStore: Map<string, GroupKey> = new Map<string, GroupKey>();

function getGroupKey(stage: string, isRework: boolean): GroupKey {
  const encodedKey = `${stage}/${isRework}`;

  let result = keyStore.get(encodedKey);
  if (result !== undefined) {
    return result;
  }

  result = { stage: stage, isRework: isRework };

  keyStore.set(encodedKey, result);

  return result;
}

export function calculateLosses(
  events: TaskEventData[],
): Map<GroupKey, number> {
  const filteredEvents: TaskEventData[] = events.filter(
    (event) => event.task_type == "development" && event.event_type == "end",
  );

  // Reference map of total number of tasks by stage
  const taskCounts: Map<string, number> = new Map<string, number>(
    [...Map.groupBy(filteredEvents, (e) => e.event)].map(([stage, events]) => [
      stage,
      Map.groupBy(events, (e) => e.task_id).size,
    ]),
  );

  // Grouped by stage and subcategory
  const eventsByStageAndRework: Map<GroupKey, TaskEventData[]> = Map.groupBy(
    filteredEvents,
    (e): GroupKey => getGroupKey(e.event, e.is_rework),
  );

  const result: Map<GroupKey, number> = new Map<GroupKey, number>(
    [...eventsByStageAndRework.entries()].map(([key, eventsByGroup]) => {
      /* Summarize loss for each task in the {stage,rework} group. 
             1. group events by task
             2. map-reduce the set of task-events to total loss per task
             3. return the average
          */

      const taskLossTotals = [
        ...Map.groupBy(eventsByGroup, (e) => e.task_id).values(),
      ].map((events: TaskEventData[]) =>
        events.reduce((sum, n) => sum + -100 * n.loss, 0),
      );

      const average =
        taskLossTotals.reduce((sum, n) => sum + n, 0) /
        (taskCounts.get(key.stage) ?? 0);

      return [key, average] as const;
    }),
  );

  return result;
}
