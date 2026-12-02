import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { Chart as ChartJS } from 'chart.js'
import { EngagementChart } from '../src/components/EngagementChart'

describe('EngagementChart', () => {
  it('renders a multi-tenant chart with a total', () => {
    render(
      <EngagementChart
        title="Active Members (30d)"
        current={9}
        series={{
          dates: ['2026-11-01', '2026-11-02'],
          perTenant: [
            { id: 'a', name: 'Tenant A', values: [1, 4], color: '#2563eb' },
            { id: 'b', name: 'Tenant B', values: [2, 5], color: '#dc2626' },
          ],
          aggregate: [3, 9],
        }}
      />,
    )
  })

  it('does not register the labels plugin globally, so other charts stay unlabelled', () => {
    expect(() => ChartJS.registry.getPlugin('datalabels')).toThrow()
  })
})
