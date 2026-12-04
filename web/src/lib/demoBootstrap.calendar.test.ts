import { describe, it, expect, afterEach } from 'vitest'
import { applyDemoBootstrap } from './demoBootstrap'
import { setDemoDate, todayIso } from './calendarGrid'
import { setDemoOffsetDays } from './time'
import { epochToLocalDay } from '../../../shared/time'

const tag = (name: string, content: string) => {
  const m = document.createElement('meta')
  m.setAttribute('name', name)
  m.setAttribute('content', content)
  document.head.appendChild(m)
}

afterEach(() => {
  document.head.querySelectorAll('meta[name^="fv-demo-"]').forEach(m => m.remove())
  setDemoDate(undefined)
  setDemoOffsetDays(0)
})

describe('applyDemoBootstrap and the calendar', () => {
  it("makes the demo date the calendar's today before config answers", () => {
    tag('fv-demo-date', '2026-03-06')
    tag('fv-demo-offset-days', '273')
    applyDemoBootstrap()
    expect(todayIso()).toBe('2026-03-06')
  })

  it('leaves today alone on a page with no tags', () => {
    applyDemoBootstrap()
    expect(todayIso()).toBe(epochToLocalDay(Date.now()))
  })
})
