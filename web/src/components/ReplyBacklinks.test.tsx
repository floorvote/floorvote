// The "↓ X replied" line under a quoted comment (#1345).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ReplyBacklinks } from './ReplyBacklinks'
import { color } from '../styles/tokens'

const r = (commentId: string, userName: string) => ({ commentId, userName })

function line(container: HTMLElement) { return container.textContent }

describe('ReplyBacklinks', () => {
  it('names one replier: "X replied"', () => {
    const { container } = render(<ReplyBacklinks replies={[r('a', 'Karen Waters')]} onJump={vi.fn()} />)
    expect(line(container)).toBe('↓ Karen Waters replied')
  })

  it('names two repliers without a comma: "X and Y replied"', () => {
    const { container } = render(<ReplyBacklinks replies={[r('a', 'Karen Waters'), r('b', 'Devon Clarke')]} onJump={vi.fn()} />)
    expect(line(container)).toBe('↓ Karen Waters and Devon Clarke replied')
  })

  it('names three with the Oxford comma: "X, Y, and Z replied"', () => {
    const { container } = render(<ReplyBacklinks replies={[r('a', 'Karen Waters'), r('b', 'Devon Clarke'), r('c', 'Aaron Greer')]} onJump={vi.fn()} />)
    expect(line(container)).toBe('↓ Karen Waters, Devon Clarke, and Aaron Greer replied')
  })

  it('names four with the Oxford comma', () => {
    const { container } = render(<ReplyBacklinks replies={[r('a', 'A One'), r('b', 'B Two'), r('c', 'C Three'), r('d', 'D Four')]} onJump={vi.fn()} />)
    expect(line(container)).toBe('↓ A One, B Two, C Three, and D Four replied')
  })

  it('jumps to that reply when a name is activated', () => {
    const onJump = vi.fn()
    render(<ReplyBacklinks replies={[r('a', 'Karen Waters'), r('b', 'Devon Clarke')]} onJump={onJump} />)
    fireEvent.click(screen.getByRole('link', { name: 'Devon Clarke' }))
    expect(onJump).toHaveBeenCalledWith('b')
    fireEvent.click(screen.getByRole('link', { name: 'Karen Waters' }))
    expect(onJump).toHaveBeenLastCalledWith('a')
  })

  it('keeps a modified click (new tab) as a plain link to the comment', () => {
    const onJump = vi.fn()
    render(<ReplyBacklinks replies={[r('a', 'Karen Waters')]} onJump={onJump} />)
    const link = screen.getByRole('link', { name: 'Karen Waters' })
    expect(link.getAttribute('href')).toBe('#comment-a')
    fireEvent.click(link, { metaKey: true })
    expect(onJump).not.toHaveBeenCalled()
  })

  it('colors only the names as links: the arrow, "and", commas, and "replied" are muted text', () => {
    const { container } = render(<ReplyBacklinks replies={[r('a', 'A One'), r('b', 'B Two'), r('c', 'C Three')]} onJump={vi.fn()} />)
    const line = container.firstChild as HTMLElement
    expect(line.style.color).toBe(color.textMuted)
    for (const link of screen.getAllByRole('link')) expect(link.style.color).toBe(color.linkBlue)
  })

  it('highlights a reply while its name is hovered or focused, and clears it on leave or blur', () => {
    const onHighlight = vi.fn()
    render(<ReplyBacklinks replies={[r('a', 'Karen Waters'), r('b', 'Devon Clarke')]} onJump={vi.fn()} onHighlight={onHighlight} />)
    const devon = screen.getByRole('link', { name: 'Devon Clarke' })
    fireEvent.mouseEnter(devon)
    expect(onHighlight).toHaveBeenLastCalledWith('b')
    fireEvent.mouseLeave(devon)
    expect(onHighlight).toHaveBeenLastCalledWith(null)
    fireEvent.focus(screen.getByRole('link', { name: 'Karen Waters' }))
    expect(onHighlight).toHaveBeenLastCalledWith('a')
    fireEvent.blur(screen.getByRole('link', { name: 'Karen Waters' }))
    expect(onHighlight).toHaveBeenLastCalledWith(null)
  })

  it('renders nothing for no replies', () => {
    const { container } = render(<ReplyBacklinks replies={[]} onJump={vi.fn()} />)
    expect(container.firstChild).toBeNull()
  })
})
