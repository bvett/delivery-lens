import { useEffect, useRef, useState } from "react";
import Plotly from "plotly.js/dist/plotly-basic.min.js";
import type { Data, Layout } from "plotly.js";
import {
  plotMeanStageLoss,
  plotResourceUtilization,
  plotResourceBacklog,
  summaryTraces,
} from "./plots";
import type { Detail, PlotData } from "./plots";
import type { Run, Outcome } from "./types";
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
            toImageButtonOptions: { format: "png", filename: "delivery-lens" },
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

const value = (n: number | null | undefined) =>
  n == null ? "N/A" : `${n.toFixed(2)}%`;
export { value as percent };

export function Charts({
  runs,
  tab,
  details,
  context,
  maxSeries = 12,
}: {
  runs: Run[];
  tab: number;
  details: Detail[];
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
  let plotData: PlotData;

  if (tab < 2) {
    const axis = tab === 0 ? "team_size" : "deployment_cadence";

    plotData = {
      traces: summaryTraces(runs, axis),
      xTitle:
        tab === 0
          ? "Developers in team"
          : "Deployment interval (time units; 0 = continuous)",
      yTitle: "Value lost (%)",
      note: "Lower is better. One seeded simulation per scenario; differences are observations, not estimates of statistical significance.",
    };
  } else if (tab === 2) {
    plotData = plotMeanStageLoss(details);
  } else if (tab === 3) {
    plotData = plotResourceUtilization(details);
  } else {
    plotData = plotResourceBacklog(details);
  }
  const total = plotData.traces.length;
  if (tab < 2) plotData.traces = plotData.traces.slice(0, maxSeries);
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
      title: { text: plotData.xTitle },
      gridcolor: "#edf1ec",
      zerolinecolor: "#c7d3cb",
      automargin: true,
    },
    yaxis: {
      title: { text: plotData.yTitle },
      gridcolor: "#edf1ec",
      rangemode: "tozero",
      automargin: true,
      type: "-",
    },
    legend: {
      orientation: "h",
      y: -0.28,
      font: { size: 11 },
      title: [2, 4].includes(tab)
        ? { text: "Interval (Comparison)" }
        : undefined,
    },
    barmode: [2, 3].includes(tab) ? "stack" : "group",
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
          data={plotData.traces}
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
      <p className="chart-note">{plotData.note}</p>
      {total > maxSeries && tab !== 3 && (
        <p className="hint">
          Showing {maxSeries} of {total} series. Increase the series limit or
          select fewer comparisons.
        </p>
      )}
    </>
  );
}
