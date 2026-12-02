import type { EngagementSeries } from '../components/EngagementChart'

// Chart.js config for the engagement line charts. Hovering picks the single
// nearest line (the old index-mode tooltip listed every tenant alphabetically
// and covered the chart), and on multi-tenant charts the top tenants are named
// at the ends of their lines by chartjs-plugin-datalabels.

const TOTAL_COLOR = '#1e3a5f'
const TENANT_WIDTH = 1.5
const TOTAL_WIDTH = 2.5
const HOVER_WIDTH = 3
const FADED_TENANT_ALPHA = 0.18
const FADED_TOTAL_ALPHA = 0.35
const LEADER_COUNT = 3
const LABEL_MAX_CHARS = 14
const LABEL_ROOM_PX = 112
const LABEL_GAP_PX = 13

function lastDrawnIndex(values: (number | null)[]): number {
  for (let i = values.length - 1; i >= 0; i--) if (values[i] !== null) return i
  return -1
}

/** Indexes of the tenants with the highest latest (non-null, non-zero) value. */
export function leaderIndexes(
  perTenant: EngagementSeries['perTenant'],
  n = LEADER_COUNT,
): Set<number> {
  return new Set(rankedLeaders(perTenant, n))
}

/** Leaders as an array, highest latest value first. */
function rankedLeaders(perTenant: EngagementSeries['perTenant'], n: number): number[] {
  const ranked = perTenant
    .map((t, i) => {
      const last = lastDrawnIndex(t.values)
      return { i, v: last < 0 ? 0 : (t.values[last] as number) }
    })
    .filter(x => x.v > 0)
    .sort((a, b) => b.v - a.v || a.i - b.i)
  return ranked.slice(0, n).map(x => x.i)
}

/**
 * Which end-of-line labels to draw. Candidates arrive in priority order (the
 * total, then leaders by value); each is kept unless it would sit within
 * `gap` pixels of a label already kept. Replaces datalabels' display: 'auto',
 * whose tie-break favours the lower dataset index rather than the larger value.
 */
export function pickLabels(candidates: { i: number; y: number | undefined }[], gap = LABEL_GAP_PX): Set<number> {
  const kept: { i: number; y: number }[] = []
  for (const c of candidates) {
    if (c.y === undefined || Number.isNaN(c.y)) continue
    if (kept.every(k => Math.abs(k.y - (c.y as number)) >= gap)) kept.push({ i: c.i, y: c.y })
  }
  return new Set(kept.map(k => k.i))
}

function withAlpha(hex: string, alpha: number): string {
  return hex + Math.round(alpha * 255).toString(16).padStart(2, '0')
}

/** Line style for dataset `i` when dataset `hit` (or nothing) is hovered. */
export function lineEmphasis(base: string, isTotal: boolean, i: number, hit: number | null) {
  const restWidth = isTotal ? TOTAL_WIDTH : TENANT_WIDTH
  if (hit === null) return { borderColor: base, borderWidth: restWidth }
  if (hit === i) return { borderColor: base, borderWidth: HOVER_WIDTH }
  return {
    borderColor: withAlpha(base, isTotal ? FADED_TOTAL_ALPHA : FADED_TENANT_ALPHA),
    borderWidth: restWidth,
  }
}

export function shortLabel(name: string): string {
  return name.length > LABEL_MAX_CHARS ? `${name.slice(0, LABEL_MAX_CHARS - 1)}…` : name
}

type Ctx = { datasetIndex: number; dataIndex: number }
type LabelCtx = Ctx & { chart: { scales: { y: { getPixelForValue: (v: number) => number } } } }

export function buildEngagementChartConfig(series: EngagementSeries) {
  const datasets: any[] = series.perTenant.map(t => ({
    label: t.name,
    data: t.values,
    borderColor: t.color,
    backgroundColor: 'transparent',
    borderWidth: TENANT_WIDTH,
    pointRadius: 0,
    pointHoverRadius: 3,
    spanGaps: false,
  }))
  const totalIndex = series.aggregate ? datasets.length : -1
  if (series.aggregate) {
    datasets.push({
      label: 'Total',
      data: series.aggregate,
      borderColor: TOTAL_COLOR,
      backgroundColor: 'transparent',
      borderWidth: TOTAL_WIDTH,
      pointRadius: 0,
      pointHoverRadius: 4,
      spanGaps: false,
    })
  }
  const baseColors: string[] = datasets.map(d => d.borderColor)

  const labelled = series.perTenant.length > 1
  const labelAt = datasets.map(d => lastDrawnIndex(d.data))
  const labelOrder = labelled
    ? [...(totalIndex >= 0 ? [totalIndex] : []), ...rankedLeaders(series.perTenant, LEADER_COUNT)]
    : []

  const options = {
    responsive: true,
    maintainAspectRatio: false,
    layout: { padding: { right: labelled ? LABEL_ROOM_PX : 0 } },
    interaction: { mode: 'nearest' as const, axis: 'xy' as const, intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        boxWidth: 10,
        boxHeight: 10,
        callbacks: {
          afterBody: (items: Ctx[]) => {
            const item = items[0]
            if (!series.aggregate || !item || item.datasetIndex === totalIndex) return []
            return [`Total: ${series.aggregate[item.dataIndex] ?? '—'}`]
          },
        },
      },
      datalabels: {
        // The total wins any overlap, then leaders in order of value. Positions
        // come from the y scale, not the points: datalabels evaluates this once
        // per update, which on first draw is mid-animation with every point
        // still at the baseline.
        display: (c: LabelCtx): boolean => {
          if (c.dataIndex !== labelAt[c.datasetIndex] || !labelOrder.includes(c.datasetIndex)) return false
          const y = (i: number) => c.chart.scales.y.getPixelForValue(datasets[i].data[labelAt[i]])
          const shown = pickLabels(labelOrder.map(i => ({ i, y: y(i) })))
          return shown.has(c.datasetIndex)
        },
        formatter: (v: number, c: { datasetIndex: number }) =>
          c.datasetIndex === totalIndex ? `Total ${v}` : `${shortLabel(datasets[c.datasetIndex].label)} ${v}`,
        color: (c: { datasetIndex: number }) => baseColors[c.datasetIndex],
        font: (c: { datasetIndex: number }) => ({ size: 10, weight: c.datasetIndex === totalIndex ? 700 : 600 }),
        align: 'right' as const,
        anchor: 'center' as const,
        offset: 4,
        padding: 1,
        clip: false,
      },
    },
    onHover: (_e: unknown, elements: { datasetIndex: number }[], chart: any) => {
      const hit = elements[0]?.datasetIndex ?? null
      let changed = false
      chart.data.datasets.forEach((d: any, i: number) => {
        const s = lineEmphasis(baseColors[i], i === totalIndex, i, hit)
        if (d.borderColor !== s.borderColor || d.borderWidth !== s.borderWidth) {
          Object.assign(d, s)
          changed = true
        }
      })
      if (changed) chart.update('none')
    },
    scales: {
      x: { display: true, ticks: { maxTicksLimit: labelled ? 4 : 6, maxRotation: 0, autoSkipPadding: 12, font: { size: 10 } } },
      y: { display: true, beginAtZero: true, ticks: { font: { size: 10 } } },
    },
  }

  // Chart.js doesn't call onHover when the pointer leaves the canvas, so
  // restore resting styles on its mouseout event.
  const resetOnLeave = {
    id: 'engagementEmphasisReset',
    afterEvent: (chart: any, args: { event: { type: string } }) => {
      if (args.event.type !== 'mouseout') return
      chart.data.datasets.forEach((d: any, i: number) =>
        Object.assign(d, lineEmphasis(baseColors[i], i === totalIndex, i, null)))
      chart.update('none')
    },
  }

  return { data: { labels: series.dates, datasets }, options, plugins: [resetOnLeave] }
}
