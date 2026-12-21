/**
 * Regression: opening the Calendar via the sidebar's deferred-nav link seeds
 * events from router state, so `loaded` is true on the FIRST render — before the
 * parent has measured the sticky header. The today-scroll runs as a child layout
 * effect (before the parent's measure effect), so if it fires while headerHeight
 * is still 0 it uses scrollMarginTop = 0 + TOP_GAP and lands today UNDER the
 * sticky header ("today sits too high / scrolled past").
 *
 * On mobile a second effect compounds it: the header reflows on web-font load
 * (FOUT) — the action buttons wrap to two rows under the fallback font (taller
 * header), then collapse to one when the font swaps in (shorter). The first
 * scroll uses the transient taller height, so today lands too LOW once the
 * header shrinks. So the scroll must (a) wait until headerHeight is measured,
 * and (b) re-pin whenever the header height changes — until the user scrolls.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { AgendaView } from './AgendaView'
import { SCROLL_MARGIN } from '../demoTourGeometry'
import { DemoTourStopProvider, useSetDemoTourStop } from '../../context/DemoTourStopContext'
import type { TourAnchor } from '../../../../shared/demoGuide'

const noop = () => {}
const baseProps = {
  events: [],
  isAdmin: false,
  onEdit: noop,
  onDelete: noop,
  onRestore: noop,
  billOptions: [],
  editingId: null,
  onEditSave: noop,
  onEditCancel: noop,
  focusEventId: null,
  onFocusHandled: noop,
}

function tree(headerHeight: number, loaded = true) {
  // Wrap in <main> so AgendaView's user-interaction listener (which attaches to
  // the closest scroll container) has something to bind to.
  return (
    <MemoryRouter>
      <main>
        <AgendaView {...baseProps} loaded={loaded} headerHeight={headerHeight} />
      </main>
    </MemoryRouter>
  )
}

describe('AgendaView scroll-to-today', () => {
  // The today-scroll scrolls the `main` container directly (via scrollTo) rather
  // than scrollIntoView, so the window — and the fixed mobile top bar — never move.
  let scrollSpy: ReturnType<typeof vi.fn>
  let original: typeof Element.prototype.scrollTo
  beforeEach(() => {
    scrollSpy = vi.fn()
    original = Element.prototype.scrollTo
    Element.prototype.scrollTo = scrollSpy as unknown as typeof Element.prototype.scrollTo
  })
  afterEach(() => {
    Element.prototype.scrollTo = original
  })

  it('does NOT scroll while the header height is still 0 (unmeasured)', () => {
    render(tree(0))
    expect(scrollSpy).not.toHaveBeenCalled()
  })

  it('scrolls today into view once the header height is measured', () => {
    const { rerender } = render(tree(0))
    expect(scrollSpy).not.toHaveBeenCalled()
    rerender(tree(107))
    expect(scrollSpy).toHaveBeenCalledTimes(1)
  })

  it('re-pins today when the header height changes (e.g. web-font reflow)', () => {
    const { rerender } = render(tree(148))
    expect(scrollSpy).toHaveBeenCalledTimes(1)
    rerender(tree(107)) // header shrank after the font loaded
    expect(scrollSpy).toHaveBeenCalledTimes(2)
  })

  // Today lands 12px below the sticky header, as it always has. Only while the demo tour's calendar stop is showing
  // does it land SCROLL_MARGIN below (#1284), where the tour lands it, so the spotlight's outline (8px out) clears the
  // header and the two scrolls agree.
  describe('the gap below the header', () => {
    let rect: { mockRestore: () => void }
    beforeEach(() => {
      rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const top = this.id.startsWith('agenda-date-') ? 1000 : 0
        return { x: 0, y: top, left: 0, top, width: 600, height: 40, right: 600, bottom: top + 40, toJSON() {} } as DOMRect
      })
    })
    afterEach(() => rect.mockRestore())
    /** Sets the tour's current stop, as the demo tour does. */
    function Stop({ anchor }: { anchor: TourAnchor | null }) {
      const set = useSetDemoTourStop()
      useEffect(() => { set(anchor) }, [anchor, set])
      return null
    }
    const inDemo = (anchor: TourAnchor | null) => <DemoTourStopProvider><Stop anchor={anchor} />{tree(107)}</DemoTourStopProvider>

    it('lands today 12px below the sticky header on any calendar', () => {
      render(tree(107))
      expect(scrollSpy).toHaveBeenLastCalledWith({ top: 1000 - 107 - 12 })
    })

    it('lands today 12px below it in a demo with no tour running', () => {
      render(inDemo(null))
      expect(scrollSpy).toHaveBeenLastCalledWith({ top: 1000 - 107 - 12 })
    })

    it('lands today 12px below it while the tour is on another stop', () => {
      render(inDemo('bills-list'))
      expect(scrollSpy).toHaveBeenLastCalledWith({ top: 1000 - 107 - 12 })
    })

    it('lands today SCROLL_MARGIN below it while the tour\'s calendar stop is showing', () => {
      render(inDemo('calendar'))
      expect(scrollSpy).toHaveBeenLastCalledWith({ top: 1000 - 107 - SCROLL_MARGIN })
    })

    it('re-lands today SCROLL_MARGIN below it when the calendar stop begins with the agenda already on screen', () => {
      const { rerender } = render(inDemo(null))
      expect(scrollSpy).toHaveBeenLastCalledWith({ top: 1000 - 107 - 12 })
      rerender(inDemo('calendar'))
      expect(scrollSpy).toHaveBeenLastCalledWith({ top: 1000 - 107 - SCROLL_MARGIN })
    })

    it('leaves the page alone when the calendar stop begins after the visitor has scrolled', () => {
      const { rerender, container } = render(inDemo(null))
      fireEvent.wheel(container.querySelector('main')!)
      const calls = scrollSpy.mock.calls.length
      rerender(inDemo('calendar'))
      expect(scrollSpy.mock.calls.length).toBe(calls)
    })

    it('goes back to 12px for the next pin once the calendar stop is over, without moving the page itself', () => {
      const { rerender } = render(inDemo('calendar'))
      const calls = scrollSpy.mock.calls.length
      rerender(inDemo(null))
      // The tour ending does not scroll the page.
      expect(scrollSpy.mock.calls.length).toBe(calls)
      // A later pin (the header settling) uses 12 again.
      rerender(<DemoTourStopProvider><Stop anchor={null} />{tree(120)}</DemoTourStopProvider>)
      expect(scrollSpy).toHaveBeenLastCalledWith({ top: 1000 - 120 - 12 })
    })
  })

  it('does not re-pin on a re-render that leaves the header height unchanged', () => {
    const { rerender } = render(tree(107))
    expect(scrollSpy).toHaveBeenCalledTimes(1)
    rerender(tree(107))
    expect(scrollSpy).toHaveBeenCalledTimes(1)
  })

  it('stops re-pinning once the user scrolls', () => {
    const { rerender, container } = render(tree(148))
    expect(scrollSpy).toHaveBeenCalledTimes(1)
    const main = container.querySelector('main')!
    fireEvent.wheel(main) // user takes over
    rerender(tree(107))
    expect(scrollSpy).toHaveBeenCalledTimes(1) // no further re-pin
  })
})
