import type { Data } from "plotly.js";
import type { Run, ResultView, Outcome, TaskEventData } from "./types";

export const palette = [
  "#0e766e",
  "#d77938",
  "#496ba6",
  "#a0588b",
  "#65974e",
  "#9b803a",
  "#675ba6",
  "#337a91",
];

const colors = new Map<string, string>();
export function color(id: string) {
  if (!colors.has(id)) colors.set(id, palette[colors.size % palette.length]);
  return colors.get(id)!;
}

export type PlotData = {
  traces: Data[];
  xTitle: string;
  yTitle: string;
  note?: string;
};
export type Detail = { run: Run; outcome: Outcome; view: ResultView };
type DetailChartFunc = (details: Detail[]) => PlotData;

type CadenceKey = { runId: string; runName: string; interval: number };

function createSeriesLabel(cadenceKey: CadenceKey): string {
  return `${cadenceKey.interval} (${cadenceKey.runName})`;
}

function createOffsetGroup(cadenceKey: CadenceKey): string {
  return `${cadenceKey.runId}/${cadenceKey.interval}`;
}

function groupByCadence(details: Detail[]): [CadenceKey, Detail[]][] {
  return [
    ...Map.groupBy(details, (detail: Detail) => {
      return {
        runId: detail.run.id,
        runName: detail.run.name,
        interval: detail.outcome.scenario.settings.deployment_cadence,
      };
    }).entries(),
  ];
}

export const plotMeanStageLoss: DetailChartFunc = (details) => {
  // Mean Stage Loss plot

  /*
      Present stage-based loss as a cadence-level average of losses across all scenarios.
      This enables cadence-based comparisons to be made across models that may vary in 
      multiple dimensions.
    */

  // Use consistent bar color for cadence across runs
  const cadenceColormap = new Map<number, string>();

  const workflowStageLabels: [string, string][] = [
    ["pending", "Waiting for Development"],
    ["development", "Development"],
    ["dev_complete", "Waiting for QA"],
    ["qa_testing", "QA Testing"],
    ["qa_complete", "Waiting for Deployment"],
    ["deployment", "Deployment"],
    ["delivery", "Delivery"],
    ["support_complete", "Support Complete"],
  ];
  const workflowStageLabelMap: Map<string, string> = new Map();

  for (const l of workflowStageLabels) {
    workflowStageLabelMap.set(l[0], l[1]);
  }

  /* keyStore and getGroupKey manage object references that
     enable map indexing by multiple properties
  */

  type GroupKey = { stage: string; isRework: boolean };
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

  return {
    traces: groupByCadence(details).map(([cadenceKey, detailGroup], idx) => {
      const groupCadence = cadenceKey.interval;

      if (!cadenceColormap.has(groupCadence)) {
        cadenceColormap.set(groupCadence, palette[idx % palette.length]);
      }

      const filteredEvents: TaskEventData[] = detailGroup
        .flatMap((d) => d.view.event_metadata)
        .filter(
          (event) =>
            event.task_type == "development" && event.event_type == "end",
        );

      // Reference map of total number of tasks by stage
      const taskCounts: Map<string, number> = new Map<string, number>(
        [...Map.groupBy(filteredEvents, (e) => e.event)].map(
          ([stage, events]) => [
            stage,
            Map.groupBy(events, (e) => e.task_id).size,
          ],
        ),
      );

      // Grouped by stage and subcategory
      const eventsByStageAndRework: Map<GroupKey, TaskEventData[]> =
        Map.groupBy(filteredEvents, (e): GroupKey =>
          getGroupKey(e.event, e.is_rework),
        );

      const averageLosses: Map<GroupKey, number> = new Map<GroupKey, number>(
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

      const trace: Data = {
        type: "bar",
        name: createSeriesLabel(cadenceKey),
        offsetgroup: createOffsetGroup(cadenceKey),
        x: [...averageLosses.keys()].map(
          (groupKey) => workflowStageLabelMap.get(groupKey.stage) ?? "",
        ),
        y: [...averageLosses.values()],
        customdata: [...averageLosses.keys()].map(
          (groupKey) => `${groupKey.isRework}`,
        ),
        text: [...averageLosses.entries()].map((kv): string =>
          kv[0].isRework
            ? `${kv[1].toFixed(2)}% rework`
            : `${kv[1].toFixed(2)}%`,
        ),
        marker: {
          color: cadenceColormap.get(groupCadence),
          opacity: [...averageLosses.keys()].map((groupKey) =>
            groupKey.isRework ? 0.65 : 1,
          ),
        },
        hovertemplate: "%{text}<extra> interval:%{data.name}</extra>",
        showlegend: true,
      };
      return trace;
    }),
    xTitle: "Workflow Stage",
    yTitle: "Mean Stage Loss (%)",
  };
};

export const plotResourceUtilization: DetailChartFunc = (details) => {
  // Resource Utilization Plot

  /*
      Provides a breakdown of how resources used for Development, QA, and Deployment
      are utilized.  Activity is classified as:
      
      Idle: Resource is not being utilized

      Interrupted: Resource paused ongoing work to complete a task that required immediate 
        attention.  An example is support work.

      Unproductive: Work performed on a task by a resource was unsuccessful.  Examples include 
        a failed QA test or failed deployment attempt.

      Productive: Work was successfully performed on a task.

      Values are presented as a percentage of total simulation time, and are grouped
      by simulation run and cadence.

    */

  const categories = [
    ["failure_t", "Unproductive"],
    ["success_t", "Productive"],
    ["interruption_t", "Interrupted"],
    ["idle_t", "Idle"],
  ];

  /* Group data by simulation run and cadence.  Within each group, multiple data 
       elements represent scenarios that vary by non-cadence parameters such as team size,
       efficiencies, error rates, etc.
    */

  // Produce a trace for each run/cadence and category
  return {
    traces: categories.flatMap(([catKey, catLabel], catIndex) => {
      const result = groupByCadence(details).flatMap(
        ([cadenceKey, detailGroup], idx) => {
          const activities = detailGroup.flatMap((detail: Detail) => {
            return detail.view.metrics.activity;
          });

          const groupedActivities = Map.groupBy(activities, (d) => d.label);

          const dataAggregated = new Map<string, number>();

          // Calculate the averages for the time category (cat_key) for each resource type

          for (const [label, stageActivities] of groupedActivities.entries()) {
            const avg =
              stageActivities.reduce(
                (sum, a) => sum + (a.shares[catKey] ? a.shares[catKey] : 0),
                0,
              ) / stageActivities.length;

            dataAggregated.set(label, avg);
          }

          const trace: Data = {
            type: "bar",
            name: catLabel,
            offsetgroup: createOffsetGroup(cadenceKey),
            x: Array.from(dataAggregated.keys()),
            y: Array.from(dataAggregated.values()),
            text: Array.from(dataAggregated.values()).map(
              (v) => `${v.toFixed(2)}`,
            ),
            marker: { color: palette[catIndex] },
            hovertemplate: `%{y:.2f}% %{fullData.name}<extra>interval:${cadenceKey.interval} (${cadenceKey.runName})</extra>`,
            showlegend: idx == 0,
          };
          return trace;
        },
      );
      return result;
    }),
    xTitle: "Workflow Stage",
    yTitle: "Time Share (%)",
  };
};

export const plotResourceBacklog: DetailChartFunc = (details) => {
  // Resource Backlog Plot

  let note =
    "Requests may contain batches of tasks. This excludes waiting for a deployment interval before requesting a resource.";
  if (details.some((d) => d.view.metrics.backlog.some((b) => b.reduced)))
    note += " Reduced-resolution display; CSV exports retain all events.";

  return {
    traces: groupByCadence(details).flatMap(
      ([cadenceKey, detailGroup], idx) => {
        /* 
          Calculate the average amount of time (as a percentage of
          total simulation time) that a backlog existed for each
          of the resource pools (Development, QA Testing, and 
          Deployment).

          Since there may be multiple scenario results for the 
          same run & cadence, these need to be averaged together.

        */

        /*
          Consolidate backlog data for detaiGroup
          into single array
        */

        const allBacklogs = detailGroup.flatMap((detail: Detail) => {
          return detail.view.metrics.backlog;
        });

        // Group backlogs by resource (label)

        const backlogsGrouped = Map.groupBy(
          allBacklogs,
          (backlog: {
            stage: string;
            label: string;
            time: number[];
            waiting: number[];
          }) => backlog.label,
        );

        const aggregated = new Map<string, number>();

        for (const [label, backlogs] of backlogsGrouped.entries()) {
          //Calculate average % backlogged time for each resource

          const backlogAverages: number[] = [];

          for (const backlog of backlogs) {
            /*
              backlog.time is an array of timestamps that correlate 
              (by index) to backlog.waiting, which indicates how many
              tasks were waiting for a resource at the corresponding
              time.  Both arrays are equal-length.

              First, construct timeDeltas, which contains forward-looking
              deltas:
                timeDeltas[x] = backlog.time[x+1] - backlog.time[x]
                timeDeltas[timeDeltas.length-1] = 0

            */

            const timeDeltas = backlog.time.map((t, i, arr) => {
              return i < arr.length - 1 ? arr[i + 1] - t : 0;
            });

            /*
              Calculate the average by summing all deltas where
              there is a corresponding backlog, then dividing
              by the last timestamp for the backlog
            */

            const avg =
              timeDeltas.reduce((sum, current, index) => {
                return backlog.waiting[index] > 0 ? sum + current : sum;
              }, 0) / backlog.time[backlog.time.length - 1];

            // store the average for the backlog
            backlogAverages.push(avg);
          }

          const resourceAverage =
            backlogAverages.reduce((sum, n) => sum + n, 0) /
            backlogAverages.length;

          aggregated.set(label, resourceAverage);
        }

        const trace: Data = {
          type: "bar",
          name: createSeriesLabel(cadenceKey),
          x: Array.from(aggregated.keys()),
          y: Array.from(aggregated.values()).map((v) => v * 100),
          text: Array.from(aggregated.values()).map(
            (v) => `${(v * 100).toFixed(2)}`,
          ),
          marker: { color: palette[idx] },
          hovertemplate: "%{y:.2f}%<extra>interval:%{fullData.name}</extra>",
        };

        return trace;
      },
    ),

    xTitle: "Workflow Stage",
    yTitle: "Time Backlogged (%)",

    note: note,
  };
};

export function summaryTraces(
  runs: Run[],
  axis: "team_size" | "deployment_cadence",
): Data[] {
  const result: Data[] = [];
  for (const [runIndex, run] of runs.entries()) {
    const groups = new Map<string, Outcome[]>();
    for (const outcome of run.outcomes) {
      const { settings, definition_id, team_seed } = outcome.scenario;
      const group = JSON.stringify([
        definition_id,
        team_seed,
        Object.entries(settings).filter(([key]) => key !== axis),
      ]);
      groups.set(group, [...(groups.get(group) || []), outcome]);
    }
    for (const [group, outcomes] of groups) {
      outcomes.sort(
        (a, b) => a.scenario.settings[axis] - b.scenario.settings[axis],
      );
      const s = outcomes[0].scenario.settings;
      const differences = Object.keys(s)
        .filter(
          (key) =>
            key !== axis &&
            new Set(
              run.outcomes.map((o) =>
                JSON.stringify(o.scenario.settings[key as keyof typeof s]),
              ),
            ).size > 1,
        )
        .map((key) => `${key.replaceAll("_", " ")} ${s[key as keyof typeof s]}`)
        .join(", ");
      const name = `${run.name} · ${outcomes[0].scenario.name.split(" · ")[0]} · ${axis === "team_size" ? `interval ${s.deployment_cadence}` : `team ${s.team_size}`} · QA ${s.qa_size}${differences ? ` · ${differences}` : ""}`;
      result.push({
        uid: `${run.id}-${outcomes[0].scenario.id}`,
        x: outcomes.map((o) => o.scenario.settings[axis]),
        y: outcomes.map((o) =>
          o.status === "succeeded" ? o.loss_percent : null,
        ),
        text: outcomes.map((o) => `${o.scenario.name}<br>${o.status}`),
        name,
        type: "scatter",
        mode: outcomes.length > 1 ? "lines+markers" : "markers",
        connectgaps: false,
        line: {
          color: color(run.id + group),
          width: 2.5,
          dash: runIndex % 2 ? "dash" : "solid",
        },
        marker: { size: 8 },
        hovertemplate: "%{text}<br>Value lost: %{y:.2f}%<extra></extra>",
      });
    }
  }
  return result;
}
