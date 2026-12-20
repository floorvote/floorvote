import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const { demo } = vi.hoisted(() => ({ demo: { demoMode: false, demoLocked: false } }))
vi.mock('../../context/DemoContext', () => ({ useDemo: () => demo }))
vi.mock('../../lib/api', () => ({ apiFetch: vi.fn() }))

import { ImportEvents } from './ImportEvents'

beforeEach(() => { demo.demoLocked = false })

describe('ImportEvents demo gating', () => {
  it('enables download template and file input when not demo', () => {
    render(<ImportEvents onClose={() => {}} onImported={() => {}} />)
    expect(screen.getByRole('button', { name: 'Download CSV template' })).not.toBeDisabled()
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    expect(fileInput).not.toBeDisabled()
  })

  it('disables download template and file input in demo', () => {
    demo.demoLocked = true
    render(<ImportEvents onClose={() => {}} onImported={() => {}} />)
    expect(screen.getByRole('button', { name: 'Download CSV template' })).toBeDisabled()
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    expect(fileInput).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Upload completed CSV…' })).toBeDisabled()
  })
})

describe('ImportEvents template buttons', () => {
  it('shows "Download CSV template" and "Upload completed CSV…" side by side, styled alike, as the invite table does', () => {
    render(<ImportEvents onClose={() => {}} onImported={() => {}} />)
    const download = screen.getByRole('button', { name: 'Download CSV template' })
    const upload = screen.getByRole('button', { name: 'Upload completed CSV…' })
    expect(download.parentElement).toBe(upload.parentElement)
    expect(download.getAttribute('style')).toBe(upload.getAttribute('style'))
  })

  it('opens the file picker from "Upload completed CSV…", which still takes an .ics file', () => {
    render(<ImportEvents onClose={() => {}} onImported={() => {}} />)
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    expect(input.accept).toContain('.ics')
    const click = vi.spyOn(input, 'click')
    screen.getByRole('button', { name: 'Upload completed CSV…' }).click()
    expect(click).toHaveBeenCalled()
  })
})
