import { useEffect, useRef, useState } from "react";
import Plotly from "plotly.js/dist/plotly-basic.min.js";
import type { Data, Layout } from "plotly.js";
import type { Run, ResultView, Outcome } from "./types";
// Serialize Plotly updates and replace pending work with the newest view. Plotly
// mutates its inputs, so each render receives fresh copies of the chart description.
function PlotSurface({
  data,
  layout,
  tab,
  onRendered,
  onError,
}: {
  data: Data[];
  layout: Partial<Layout>;
  tab: number;
  onRendered: (tab: number) => void;
  onError: (error: string) => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const queue = useRef({
    pending: "",
    busy: false,
    disposed: false,
    revision: "",
  });
  const callbacks = useRef({ onRendered, onError });
  callbacks.current = { onRendered, onError };
  const description = JSON.stringify({ data, layout, tab });
  useEffect(() => {
    const state = queue.current;
    state.disposed = false;
    const target = element.current;
    return () => {
      state.disposed = true;
      if (!state.busy && target) Plotly.purge(target);
    };
  }, []);
  useEffect(() => {
    const state = queue.current;
    const target = element.current!;
    state.pending = description;
    if (state.busy) return;
    state.busy = true;
    void (async () => {
      while (state.pending && !state.disposed) {
        const next = JSON.parse(state.pending);
        state.pending = "";
        try {
          const render =
            state.revision === next.layout.uirevision
              ? Plotly.react
              : Plotly.newPlot;
          await render(target, next.data, next.layout, {
            responsive: false,
            displaylogo: false,
            scrollZoom: true,
            modeBarButtonsToRemove: ["lasso2d", "select2d"],
            toImageButtonOptions: { format: "png", filename: "value-stream" },
          });
          state.revision = next.layout.uirevision;
          if (!state.disposed && !state.pending)
            callbacks.current.onRendered(next.tab);
        } catch (error) {
          if (!state.disposed) callbacks.current.onError(String(error));
        }
      }
      state.busy = false;
      if (state.disposed) Plotly.purge(target);
    })();
  }, [description]);
  return <div ref={element} style={{ width: "100%" }} />;
}
export const tabs = [
  "Value lost / team size",
  "Value lost / deployment interval",
  "Mean stage loss",
  "Resource utilization",
  "Resource backlog",
];
const palette = [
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
const value = (n: number | null | undefined) =>
  n == null ? "N/A" : `${n.toFixed(2)}%`;
export { value as percent };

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

export function Charts({
  runs,
  tab,
  details,
  context,
  maxSeries = 12,
}: {
  runs: Run[];
  tab: number;
  details: { run: Run; outcome: Outcome; view: ResultView }[];
  context: string;
  maxSeries?: number;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [renderedTab, setRenderedTab] = useState(-1);
  const [plotError, setPlotError] = useState("");
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    let frame = 0;
    const observer = new ResizeObserver((entries) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        setWidth(Math.max(260, Math.round(entries[0].contentRect.width))),
      );
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  let traces: Data[] = [];
  let xTitle = "",
    yTitle = "",
    note = "";

  if (tab < 2) {
    const axis = tab === 0 ? "team_size" : "deployment_cadence";
    traces = summaryTraces(runs, axis);
    xTitle =
      tab === 0
        ? "Developers in team"
        : "Deployment interval (time units; 0 = continuous)";
    yTitle = "Value lost (%)";
    note =
      "Lower is better. One seeded simulation per scenario; differences are observations, not estimates of statistical significance.";
  } else if (tab === 2) {
    // Mean Stage Loss plot

    /*
      Present stage-based loss as a cadence-level average of losses across all scenarios.
      This enables cadence-based comparisons to be made across models that may vary in 
      multiple dimensions.
    */

    // Group details by {run,cadence}.
    const grouped_details = Map.groupBy(
      details,
      (detail: { run: Run; outcome: Outcome; view: ResultView }) =>
        `${detail.run.id}/${detail.outcome.scenario.settings.deployment_cadence}`,
    );

    //Associates each cadence with the average loss for each workflow stage.
    const aggregated_details: {
      run: Run;
      outcome: Outcome;
      view: ResultView;
      stage_loss_avgs: Map<string, number>;
    }[] = [];

    for (const cadence_details of grouped_details.values()) {
      // Extract and flatten stage-based data for the cadence
      const stages = cadence_details.map((cd) => cd.view.metrics.stages).flat();

      // Group the stages by label (name)
      const stage_groups = Map.groupBy(
        stages,
        (s: { label: string; stage: string; loss_percent: number }) => s.label,
      );

      // Calculate the average loss, per stage
      const stage_averages = new Map(
        [...stage_groups].map(([label, losses]) => [
          label,
          losses.reduce((sum, n) => sum + n.loss_percent, 0) / losses.length,
        ]),
      );

      // Associate the stage averages with a representative record for the cadence.

      const combined = {
        ...cadence_details[0],
        ...{ stage_loss_avgs: stage_averages },
      };

      aggregated_details.push(combined);
    }

    traces = aggregated_details.map(
      ({ run, outcome, view, stage_loss_avgs }) => ({
        type: "bar",
        name: `${run.name} @ interval:${outcome.scenario.model.deployment_cadence}`,
        x: [...stage_loss_avgs.keys()],
        y: [...stage_loss_avgs.values()],
        marker: { color: color(run.id + outcome.scenario.id) },
        hovertemplate: "%{x}<br>%{y:.2f}%<extra>%{fullData.name}</extra> ",
      }),
    );
    xTitle = "Workflow stage";
    yTitle = "Mean stage-visit loss (%)";
    note =
      "Equal weighting of completed development-task stage visits, including rework and failures. These means do not add up to overall value lost.";
  } else if (tab === 3) {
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

    const grouped_details = Map.groupBy(
      details,
      (detail: { run: Run; outcome: Outcome; view: ResultView }) =>
        `${detail.run.name} @ interval:${detail.outcome.scenario.settings.deployment_cadence}`,
    );

    // Produce a trace for each run/cadence and category

    traces = categories.flatMap(([cat_key, cat_label], cat_index) => {
      const result = Array.from(grouped_details.entries()).flatMap(
        ([cadence, detail_group], idx) => {
          const activities = detail_group.flatMap(
            (detail: { run: Run; outcome: Outcome; view: ResultView }) => {
              return detail.view.metrics.activity;
            },
          );

          const grouped_activities = Map.groupBy(activities, (d) => d.label);

          const data_aggregated = new Map<string, number>();

          // Calculate the averages for the time category (cat_key) for each resource type

          for (const [
            label,
            stage_activities,
          ] of grouped_activities.entries()) {
            const avg =
              stage_activities.reduce(
                (sum, a) => sum + (a.shares[cat_key] ? a.shares[cat_key] : 0),
                0,
              ) / stage_activities.length;

            data_aggregated.set(label, avg);
          }

          const trace: Data = {
            type: "bar",
            name: cat_label,
            offsetgroup: `${cadence}`,
            x: Array.from(data_aggregated.keys()),
            y: Array.from(data_aggregated.values()),
            text: Array.from(data_aggregated.values()).map(
              (v) => `${v.toFixed(2)}`,
            ),
            marker: { color: palette[cat_index] },
            hovertemplate: "%{y:.2f}%<extra> %{fullData.offsetgroup}</extra>",
            showlegend: idx == 0,
          };
          return trace;
        },
      );
      return result;
    });

    xTitle = "Workflow Stage";
    yTitle = "Recorded activity share (%)";
  } else {
    // Resource Backlog Plot

    // Group details by {run,cadence}.
    const grouped_details = Map.groupBy(
      details,
      (detail: { run: Run; outcome: Outcome; view: ResultView }) =>
        `${detail.run.name} @ interval:${detail.outcome.scenario.settings.deployment_cadence}`,
    );

    traces = Array.from(grouped_details.entries()).flatMap(
      ([cadence, detail_group], idx) => {
        /* 
          Calculate the average amount of time (as a percentage of
          total simulation time) that a backlog existed for each
          of the resource pools (Development, QA Testing, and 
          Deployment).

          Since there may be multiple scenario results for the 
          same run & cadence, these need to be averaged together.

        */

        /*
          Consolidate backlog data for detail_group
          into single array
        */

        const all_backlogs = detail_group.flatMap(
          (detail: { outcome: Outcome; run: Run; view: ResultView }) => {
            return detail.view.metrics.backlog;
          },
        );

        // Group backlogs by resource (label)

        const backlogs_grouped = Map.groupBy(
          all_backlogs,
          (backlog: {
            stage: string;
            label: string;
            time: number[];
            waiting: number[];
          }) => backlog.label,
        );

        const aggregated = new Map<string, number>();

        for (const [label, backlogs] of backlogs_grouped.entries()) {
          //Calculate average % backlogged time for each resource

          const backlog_averages: number[] = [];

          for (const backlog of backlogs) {
            /*
              backlog.time is an array of timestamps that correlate 
              (by index) to backlog.waiting, which indicates how many
              tasks were waiting for a resource at the corresponding
              time.  Both arrays are equal-length.

              First, construct time_deltas, which contains forward-looking
              deltas:
                time_deltas[x] = backlog.time[x+1] - backlog.time[x]
                time_deltas[time_deltas.length-1] = 0

            */

            const time_deltas = backlog.time.map((t, i, arr) => {
              return i < arr.length - 1 ? arr[i + 1] - t : 0;
            });

            /*
              Calculate the average by summing all deltas where
              there is a corresponding backlog, then dividing
              by the last timestamp for the backlog
            */

            const avg =
              time_deltas.reduce((sum, current, index) => {
                return backlog.waiting[index] > 0 ? sum + current : sum;
              }) / backlog.time[backlog.time.length - 1];

            // store the average for the backlog
            backlog_averages.push(avg);
          }

          const resource_average =
            backlog_averages.reduce((sum, n) => sum + n, 0) /
            backlog_averages.length;

          aggregated.set(label, resource_average);
        }

        const trace: Data = {
          type: "bar",
          name: cadence,
          x: Array.from(aggregated.keys()),
          y: Array.from(aggregated.values()).map((v) => v * 100),
          text: Array.from(aggregated.values()).map(
            (v) => `${(v * 100).toFixed(2)}`,
          ),
          marker: { color: palette[idx] },
          hovertemplate: "%{y:.2f}%<extra> %{fullData.name}</extra>",
        };

        return trace;
      },
    );

    xTitle = "Workflow Stage";
    yTitle = "Time Backlogged (%)";

    note =
      "Requests may contain batches of tasks. This excludes waiting for a deployment interval before requesting a resource.";
    if (details.some((d) => d.view.metrics.backlog.some((b) => b.reduced)))
      note += " Reduced-resolution display; CSV exports retain all events.";
  }
  const total = traces.length;
  if (tab <= 2) traces = traces.slice(0, maxSeries);
  const layout: Partial<Layout> = {
    autosize: false,
    width,
    height: 440,
    paper_bgcolor: "transparent",
    plot_bgcolor: "#fff",
    font: {
      family: "Inter, ui-sans-serif, system-ui",
      color: "#405653",
      size: 12,
    },
    margin: { l: 65, r: 24, t: 20, b: 85 },
    xaxis: {
      title: { text: xTitle },
      gridcolor: "#edf1ec",
      zerolinecolor: "#c7d3cb",
      automargin: true,
    },
    yaxis: {
      title: { text: yTitle },
      gridcolor: "#edf1ec",
      rangemode: "tozero",
      automargin: true,
      type: "-",
    },
    legend: { orientation: "h", y: -0.28, font: { size: 11 } },
    barmode: tab === 3 ? "stack" : "group",
    uirevision: `${context}-${tab}`,
  };
  return (
    <>
      <div
        ref={container}
        className="chart"
        aria-label={tabs[tab]}
        data-rendered-tab={renderedTab}
      >
        <PlotSurface
          data={traces}
          layout={layout}
          tab={tab}
          onRendered={(rendered) => {
            setRenderedTab(rendered);
            setPlotError("");
          }}
          onError={setPlotError}
        />
      </div>
      {plotError && (
        <p role="alert">
          Plot could not update: {plotError}. The result table remains
          available.
        </p>
      )}
      <p className="chart-note">{note}</p>
      {total > maxSeries && tab !== 3 && (
        <p className="hint">
          Showing {maxSeries} of {total} series. Increase the series limit or
          select fewer comparisons.
        </p>
      )}
    </>
  );
}
