import { useMemo, useRef } from 'react'
import { Line } from 'react-chartjs-2'
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Tooltip,
  Legend,
} from 'chart.js'
import ChartDataLabels from 'chartjs-plugin-datalabels'
import { buildEngagementChartConfig } from '../lib/engagementChartConfig'

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend)

// Registered per chart (below), not globally, so other charts get no labels.
const PLUGINS = [ChartDataLabels]

export type EngagementSeries = {
  dates: string[]
  perTenant: { id: string; name: string; values: (number | null)[]; color: string }[]
  aggregate?: (number | null)[]
}

export function EngagementChart({ title, current, series, height = 160 }: {
  title: string
  current: number | null
  series: EngagementSeries
  height?: number
}) {
  const chartRef = useRef<ChartJS<'line'>>(null)
  const { data, options, resetEmphasis } = useMemo(() => buildEngagementChartConfig(series), [series])

  return (
    <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 6, padding: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--muted)' }}>{title}</div>
        <div style={{ fontSize: 18, fontWeight: 700 }}>{current?.toLocaleString() ?? '—'}</div>
      </div>
      <div
        style={{ height }}
        onMouseLeave={() => { if (chartRef.current) resetEmphasis(chartRef.current) }}
      >
        <Line ref={chartRef} data={data} options={options as any} plugins={PLUGINS as any} />
      </div>
    </div>
  )
}
