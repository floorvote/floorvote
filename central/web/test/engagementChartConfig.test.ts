import { describe, it, expect } from 'vitest'
import {
  buildEngagementChartConfig,
  leaderIndexes,
  lineEmphasis,
  pickLabels,
  shortLabel,
} from '../src/lib/engagementChartConfig'
import type { EngagementSeries } from '../src/components/EngagementChart'

const dates = ['2026-11-01', '2026-11-02', '2026-11-03']
// A fake chart with 20px per unit, so values a unit apart don't collide.
const spread = { scales: { y: { getPixelForValue: (v: number) => 1000 - v * 20 } } }
const at = (datasetIndex: number, dataIndex: number, chart: any = spread) => ({ datasetIndex, dataIndex, chart })
const tenant = (id: string, values: (number | null)[], color = '#2563eb') => ({ id, name: `Tenant ${id}`, values, color })

describe('leaderIndexes', () => {
  it('picks the three tenants with the highest latest value', () => {
    const perTenant = [
      tenant('a', [9, 9, 1]),
      tenant('b', [0, 0, 7]),
      tenant('c', [0, 0, 3]),
      tenant('d', [0, 0, 5]),
      tenant('e', [0, 0, 2]),
    ]
    expect([...leaderIndexes(perTenant)].sort()).toEqual([1, 2, 3])
  })

  it('uses the last non-null value when the series ends in gaps', () => {
    const perTenant = [tenant('a', [1, 8, null]), tenant('b', [0, 2, 3])]
    expect([...leaderIndexes(perTenant, 1)]).toEqual([0])
  })

  it('skips tenants whose latest value is zero or missing', () => {
    const perTenant = [tenant('a', [5, 0, 0]), tenant('b', [null, null, null]), tenant('c', [0, 0, 1])]
    expect([...leaderIndexes(perTenant)]).toEqual([2])
  })

  it('breaks ties by tenant order', () => {
    const perTenant = [tenant('a', [4]), tenant('b', [4]), tenant('c', [4]), tenant('d', [4])]
    expect([...leaderIndexes(perTenant)].sort()).toEqual([0, 1, 2])
  })

  it('returns everyone when there are fewer tenants than the limit', () => {
    expect([...leaderIndexes([tenant('a', [1]), tenant('b', [2])])].sort()).toEqual([0, 1])
  })
})

describe('lineEmphasis', () => {
  it('leaves every line at its base style when nothing is hovered', () => {
    expect(lineEmphasis('#2563eb', false, 0, null)).toEqual({ borderColor: '#2563eb', borderWidth: 1.5 })
    expect(lineEmphasis('#1e3a5f', true, 3, null)).toEqual({ borderColor: '#1e3a5f', borderWidth: 2.5 })
  })

  it('thickens the hovered line and fades the others', () => {
    expect(lineEmphasis('#2563eb', false, 1, 1)).toEqual({ borderColor: '#2563eb', borderWidth: 3 })
    const other = lineEmphasis('#dc2626', false, 2, 1)
    expect(other.borderColor).toBe('#dc26262e')
    expect(other.borderWidth).toBe(1.5)
  })

  it('fades the total less than tenant lines when a tenant is hovered', () => {
    const total = lineEmphasis('#1e3a5f', true, 3, 0)
    expect(total.borderColor).toBe('#1e3a5f59')
    expect(total.borderWidth).toBe(2.5)
  })

  it('emphasizes the total when it is the hovered line', () => {
    expect(lineEmphasis('#1e3a5f', true, 3, 3)).toEqual({ borderColor: '#1e3a5f', borderWidth: 3 })
  })
})

describe('shortLabel', () => {
  it('keeps short names whole', () => {
    expect(shortLabel('City of Alder')).toBe('City of Alder')
  })

  it('truncates long names with an ellipsis', () => {
    const s = shortLabel('Granite State Clerks Network')
    expect(s).toBe('Granite State…')
    expect(s.length).toBeLessThanOrEqual(14)
  })
})

describe('buildEngagementChartConfig', () => {
  const multi: EngagementSeries = {
    dates,
    perTenant: [tenant('a', [1, 2, 3]), tenant('b', [4, 5, null], '#dc2626')],
    aggregate: [5, 7, 12],
  }
  const single: EngagementSeries = { dates, perTenant: [tenant('a', [1, 2, 3], '#1e3a5f')] }

  it('hovers the nearest line instead of listing every tenant', () => {
    const { options } = buildEngagementChartConfig(multi)
    expect(options.interaction).toEqual({ mode: 'nearest', axis: 'xy', intersect: false })
  })

  it('appends the day total to a tenant tooltip', () => {
    const { options } = buildEngagementChartConfig(multi)
    const afterBody = options.plugins.tooltip.callbacks.afterBody
    expect(afterBody([{ datasetIndex: 0, dataIndex: 1 }])).toEqual(['Total: 7'])
  })

  it('does not repeat the total when the total line is hovered', () => {
    const { options } = buildEngagementChartConfig(multi)
    const afterBody = options.plugins.tooltip.callbacks.afterBody
    expect(afterBody([{ datasetIndex: 2, dataIndex: 1 }])).toEqual([])
  })

  it('adds no total line to a chart without an aggregate', () => {
    const { options } = buildEngagementChartConfig(single)
    const afterBody = options.plugins.tooltip.callbacks.afterBody
    expect(afterBody([{ datasetIndex: 0, dataIndex: 1 }])).toEqual([])
  })

  it('labels leaders and the total at their last drawn point only', () => {
    const { options } = buildEngagementChartConfig(multi)
    const display = options.plugins.datalabels.display
    // tenant a ends at index 2; tenant b's last non-null point is index 1
    expect(display(at(0, 2))).toBe(true)
    expect(display(at(0, 1))).toBe(false)
    expect(display(at(1, 1))).toBe(true)
    expect(display(at(1, 2))).toBe(false)
    expect(display(at(2, 2))).toBe(true)
  })

  it('keeps the total and the larger tenant when labels would collide', () => {
    const s: EngagementSeries = {
      dates: ['d'],
      // b has the larger value but the higher dataset index
      perTenant: [tenant('a', [6]), tenant('b', [11]), tenant('c', [30])],
      aggregate: [47],
    }
    // 1px per unit: a (6) and b (11) sit 5px apart; c (30) is 17px below the total (47)
    // so with a 13px gap c survives; shrink the scale so it collides
    const chart = { scales: { y: { getPixelForValue: (v: number) => 500 - v * 0.6 } } }
    const display = buildEngagementChartConfig(s).options.plugins.datalabels.display
    expect(display(at(3, 0, chart))).toBe(true)  // total
    expect(display(at(2, 0, chart))).toBe(false) // c (10px from the total) collides
    expect(display(at(1, 0, chart))).toBe(true)  // b outranks a
    expect(display(at(0, 0, chart))).toBe(false)
  })

  it('does not label tenants outside the top three', () => {
    const many: EngagementSeries = {
      dates: ['d'],
      perTenant: [tenant('a', [1]), tenant('b', [9]), tenant('c', [8]), tenant('d', [7])],
      aggregate: [25],
    }
    const display = buildEngagementChartConfig(many).options.plugins.datalabels.display
    expect(display(at(0, 0))).toBe(false)
    expect(display(at(1, 0))).toBe(true)
  })

  it('formats labels with a short name and the latest value', () => {
    const { options } = buildEngagementChartConfig(multi)
    const formatter = options.plugins.datalabels.formatter
    expect(formatter(3, { datasetIndex: 0 })).toBe('Tenant a 3')
    expect(formatter(3, { datasetIndex: 2 })).toBe('Total 3')
  })

  it('reserves right-hand room for labels only on multi-tenant charts', () => {
    expect(buildEngagementChartConfig(multi).options.layout.padding.right).toBeGreaterThan(0)
    expect(buildEngagementChartConfig(single).options.layout.padding.right).toBe(0)
  })

  it('turns labels off entirely on a single-tenant chart', () => {
    const { options } = buildEngagementChartConfig(single)
    expect(options.plugins.datalabels.display(at(0, 2))).toBe(false)
  })

  it('draws the total last, in navy, on top of the tenant lines', () => {
    const { data } = buildEngagementChartConfig(multi)
    expect(data.datasets).toHaveLength(3)
    expect(data.datasets[2]).toMatchObject({ label: 'Total', borderColor: '#1e3a5f', borderWidth: 2.5 })
  })
})

describe('hover emphasis on a live chart', () => {
  const series: EngagementSeries = {
    dates,
    perTenant: [tenant('a', [1, 2, 3]), tenant('b', [4, 5, 6], '#dc2626')],
    aggregate: [5, 7, 9],
  }
  const fakeChart = (datasets: any[]) => {
    let updates = 0
    return { chart: { data: { datasets }, update: () => { updates++ } }, updates: () => updates }
  }

  it('styles every line from the hovered one and redraws once', () => {
    const { data, options } = buildEngagementChartConfig(series)
    const { chart, updates } = fakeChart(data.datasets)
    options.onHover(null, [{ datasetIndex: 1 }], chart)
    expect(data.datasets.map((d: any) => d.borderWidth)).toEqual([1.5, 3, 2.5])
    expect(data.datasets[0].borderColor).toBe('#2563eb2e')
    expect(data.datasets[2].borderColor).toBe('#1e3a5f59')
    expect(updates()).toBe(1)
  })

  it('does not redraw when the hovered line has not changed', () => {
    const { data, options } = buildEngagementChartConfig(series)
    const { chart, updates } = fakeChart(data.datasets)
    options.onHover(null, [{ datasetIndex: 1 }], chart)
    options.onHover(null, [{ datasetIndex: 1 }], chart)
    expect(updates()).toBe(1)
  })

  it('restores resting styles when hover finds no line', () => {
    const { data, options } = buildEngagementChartConfig(series)
    const { chart } = fakeChart(data.datasets)
    options.onHover(null, [{ datasetIndex: 0 }], chart)
    options.onHover(null, [], chart)
    expect(data.datasets.map((d: any) => [d.borderColor, d.borderWidth])).toEqual([
      ['#2563eb', 1.5], ['#dc2626', 1.5], ['#1e3a5f', 2.5],
    ])
  })

  it('restores resting styles when the pointer leaves the canvas', () => {
    const { data, options, plugins } = buildEngagementChartConfig(series)
    const { chart, updates } = fakeChart(data.datasets)
    options.onHover(null, [{ datasetIndex: 2 }], chart)
    plugins[0].afterEvent(chart, { event: { type: 'mouseout' } })
    expect(data.datasets.map((d: any) => [d.borderColor, d.borderWidth])).toEqual([
      ['#2563eb', 1.5], ['#dc2626', 1.5], ['#1e3a5f', 2.5],
    ])
    expect(updates()).toBe(2)
  })

  it('ignores pointer events other than leaving', () => {
    const { data, options, plugins } = buildEngagementChartConfig(series)
    const { chart, updates } = fakeChart(data.datasets)
    options.onHover(null, [{ datasetIndex: 1 }], chart)
    plugins[0].afterEvent(chart, { event: { type: 'mousemove' } })
    expect(data.datasets[1].borderWidth).toBe(3)
    expect(updates()).toBe(1)
  })
})

describe('pickLabels', () => {
  it('keeps the first candidate and drops later ones too close to a kept label', () => {
    expect([...pickLabels([{ i: 5, y: 50 }, { i: 1, y: 55 }, { i: 2, y: 70 }], 13)]).toEqual([5, 2])
  })

  it('keeps a candidate exactly the gap away', () => {
    expect([...pickLabels([{ i: 0, y: 0 }, { i: 1, y: 13 }], 13)]).toEqual([0, 1])
  })

  it('skips candidates with no drawn point', () => {
    expect([...pickLabels([{ i: 0, y: undefined }, { i: 1, y: 10 }])]).toEqual([1])
  })

  it('returns nothing for no candidates', () => {
    expect(pickLabels([]).size).toBe(0)
  })
})

describe('edge cases', () => {
  it('keeps a name of exactly the limit and truncates one past it', () => {
    expect(shortLabel('a'.repeat(14))).toBe('a'.repeat(14))
    expect(shortLabel('a'.repeat(15))).toBe(`${'a'.repeat(13)}…`)
  })

  it('shows a dash when the day total is missing', () => {
    const s: EngagementSeries = { dates, perTenant: [tenant('a', [1, 2, 3]), tenant('b', [1, 1, 1])], aggregate: [2, null, 4] }
    const afterBody = buildEngagementChartConfig(s).options.plugins.tooltip.callbacks.afterBody
    expect(afterBody([{ datasetIndex: 0, dataIndex: 1 }])).toEqual(['Total: —'])
  })

  it('does not label a chart with one visible tenant and a total', () => {
    const s: EngagementSeries = { dates, perTenant: [tenant('a', [1, 2, 3])], aggregate: [1, 2, 3] }
    const { options } = buildEngagementChartConfig(s)
    expect(options.plugins.datalabels.display(at(1, 2))).toBe(false)
    expect(options.layout.padding.right).toBe(0)
  })

  it('labels nothing for a series that is all gaps', () => {
    const s: EngagementSeries = {
      dates,
      perTenant: [tenant('a', [null, null, null]), tenant('b', [null, null, null])],
      aggregate: [null, null, null],
    }
    const display = buildEngagementChartConfig(s).options.plugins.datalabels.display
    for (const datasetIndex of [0, 1, 2]) {
      for (const dataIndex of [0, 1, 2]) expect(display(at(datasetIndex, dataIndex))).toBe(false)
    }
  })

  it('returns no tooltip extra for an empty hover list', () => {
    const s: EngagementSeries = { dates, perTenant: [tenant('a', [1, 2, 3]), tenant('b', [1, 1, 1])], aggregate: [2, 3, 4] }
    expect(buildEngagementChartConfig(s).options.plugins.tooltip.callbacks.afterBody([])).toEqual([])
  })
})
