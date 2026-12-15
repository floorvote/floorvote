import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { SortHeader } from './FilterPanel'

function headerButton() {
  return document.querySelector('button') as HTMLButtonElement
}

function arrowOf(button: HTMLElement) {
  return button.querySelector('[aria-hidden="true"]') as HTMLElement
}

describe('SortHeader', () => {
  it('hangs one aria-hidden arrow off the label wrapper, not off the button', () => {
    render(<SortHeader col="year" label="Year" current="bill" dir="desc" onSort={() => {}} />)
    const button = headerButton()
    const arrow = arrowOf(button)
    expect(arrow).not.toBeNull()
    const wrapper = arrow.parentElement as HTMLElement
    expect(wrapper).not.toBe(button)
    expect(wrapper.style.position).toBe('relative')
    expect(wrapper.textContent).toContain('Year')
    expect(arrow.style.position).toBe('absolute')
  })

  it('shows no idle pair: the arrow is hidden until hover or focus', () => {
    render(<SortHeader col="year" label="Year" current="bill" dir="desc" onSort={() => {}} />)
    const button = headerButton()
    expect(button.textContent).not.toContain('▲▼')
    expect(arrowOf(button).style.opacity).toBe('0')
    fireEvent.mouseEnter(button)
    expect(arrowOf(button).style.opacity).toBe('0.5')
    fireEvent.mouseLeave(button)
    expect(arrowOf(button).style.opacity).toBe('0')
    fireEvent.focus(button)
    expect(arrowOf(button).style.opacity).toBe('0.5')
  })

  it('shows the active column full strength with its direction glyph', () => {
    const { rerender } = render(<SortHeader col="year" label="Year" current="year" dir="desc" onSort={() => {}} />)
    let arrow = arrowOf(headerButton())
    expect(arrow.textContent).toBe('▼')
    expect(arrow.style.opacity).toBe('1')
    rerender(<SortHeader col="year" label="Year" current="year" dir="asc" onSort={() => {}} />)
    arrow = arrowOf(headerButton())
    expect(arrow.textContent).toBe('▲')
  })

  it('reads the natural direction from naturalDir', () => {
    render(<SortHeader col="bill" label="Bill" current="bill" dir="asc" naturalDir="asc" onSort={() => {}} />)
    expect(arrowOf(headerButton()).textContent).toBe('▼')
  })

  it('calls onSort with its column', () => {
    const onSort = vi.fn()
    render(<SortHeader col="year" label="Year" current="bill" dir="desc" onSort={onSort} />)
    fireEvent.click(headerButton())
    expect(onSort).toHaveBeenCalledWith('year')
  })

  it('keeps the arrow lit when focus leaves while the pointer is still over the header', () => {
    render(<SortHeader col="year" label="Year" current="bill" dir="desc" onSort={() => {}} />)
    const button = headerButton()
    fireEvent.mouseEnter(button)
    fireEvent.focus(button)
    fireEvent.blur(button)
    expect(arrowOf(button).style.opacity).toBe('0.5')
    fireEvent.mouseLeave(button)
    expect(arrowOf(button).style.opacity).toBe('0')
  })

  it('says the sort state in hidden text on the active column only', () => {
    const { rerender } = render(<SortHeader col="year" label="Year" current="year" dir="desc" onSort={() => {}} />)
    expect(headerButton().textContent).toContain(', sorted descending')
    rerender(<SortHeader col="year" label="Year" current="year" dir="asc" naturalDir="asc" onSort={() => {}} />)
    expect(headerButton().textContent).toContain(', sorted ascending')
    rerender(<SortHeader col="year" label="Year" current="bill" dir="desc" onSort={() => {}} />)
    expect(headerButton().textContent).not.toContain('sorted')
  })

  it('skips the state text when srState is false', () => {
    render(<SortHeader col="year" label="Year" current="year" dir="desc" srState={false} onSort={() => {}} />)
    expect(headerButton().textContent).not.toContain('sorted')
  })
})
