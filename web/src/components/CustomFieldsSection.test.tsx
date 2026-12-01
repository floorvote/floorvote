import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CustomFieldsSection, type CustomFieldDef } from './CustomFieldsSection'
import * as api from '../lib/api'

// Heavy editor component that breaks in jsdom.
vi.mock('./RichTextEditor', () => ({
  RichTextEditor: () => null,
}))

const TEXT_FIELD: CustomFieldDef = {
  id: 'f1',
  name: 'Committee Notes',
  slug: 'committee-notes',
  type: 'text',
  options: null,
  multiple: false,
  displayOrder: 0,
  pinned: false,
}

const VALUES = {
  f1: { value: 'Some notes', setBy: 'Admin', updatedAt: '2025-01-01 00:00:00' },
}

// The text-field "click to edit" affordance is admin-only. It must be a real,
// keyboard-operable button — not a div that only responds to a mouse click.
describe('CustomFieldsSection text field inline edit keyboard access', () => {
  it('renders the edit affordance as a button with an accessible name', () => {
    render(
      <CustomFieldsSection
        fields={[TEXT_FIELD]}
        billId="1"
        values={VALUES}
        isAdmin
        onUpdate={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: /edit committee notes/i })).toBeInTheDocument()
  })

  it('enters edit mode when the button is activated from the keyboard', async () => {
    const user = userEvent.setup()
    render(
      <CustomFieldsSection
        fields={[TEXT_FIELD]}
        billId="1"
        values={VALUES}
        isAdmin
        onUpdate={vi.fn()}
      />,
    )
    const edit = screen.getByRole('button', { name: /edit committee notes/i })
    edit.focus()
    await user.keyboard('{Enter}')

    // RichTextEditor is mocked to render null, so entering edit mode removes
    // the read-only edit affordance from the DOM — confirming the handler fired.
    expect(screen.queryByRole('button', { name: /edit committee notes/i })).not.toBeInTheDocument()
  })

  it('does not render an edit button for non-admins', () => {
    render(
      <CustomFieldsSection
        fields={[TEXT_FIELD]}
        billId="1"
        values={VALUES}
        isAdmin={false}
        onUpdate={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: /edit committee notes/i })).not.toBeInTheDocument()
    // Non-admin read-only content is still shown.
    expect(screen.getByText('Some notes')).toBeInTheDocument()
  })
})

const DATE_FIELD: CustomFieldDef = {
  id: 'f2', name: 'Due date', slug: 'due', type: 'date', options: null, multiple: false, displayOrder: 0, pinned: false,
}
const DATED = { f2: { value: '2027-01-15', setBy: 'Admin', updatedAt: '2025-01-01 00:00:00' } }

// The bill page saves each change at once; the create-draft form only collects.
describe('CustomFieldsSection saving vs collecting', () => {
  it('on the bill page, saves a change to the bill and shows who set it', async () => {
    const spy = vi.spyOn(api, 'apiFetch').mockResolvedValue({ ok: true } as never)
    const onUpdate = vi.fn()
    render(<CustomFieldsSection fields={[DATE_FIELD]} billId="b1" values={DATED} isAdmin onUpdate={onUpdate} />)
    expect(screen.getByText(/set by admin/i)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '2027-02-01' } })
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith('f2', '2027-02-01', 'You'))
    expect(spy).toHaveBeenCalledWith('/bills/b1/custom-fields', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ f2: '2027-02-01' }),
    }))
    spy.mockRestore()
  })

  it('in collect mode, hands the change to onUpdate without saving it and shows no "Set by" line', async () => {
    const spy = vi.spyOn(api, 'apiFetch').mockResolvedValue({ ok: true } as never)
    const onUpdate = vi.fn()
    render(<CustomFieldsSection collect fields={[DATE_FIELD]} values={DATED} isAdmin onUpdate={onUpdate} />)
    expect(screen.queryByText(/set by/i)).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '2027-02-01' } })
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith('f2', '2027-02-01', 'You'))
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })
})

// The value sits inside the edit <button>, so a click on a link in it also
// reaches the button's handler. It must open the link without opening the editor.
describe('CustomFieldsSection text field links', () => {
  const LINK_VALUES = {
    f1: {
      value: '<p>See <a href="https://example.com/one">first</a> and <a href="https://example.com/two">second</a> for <strong>details</strong>.</p>',
      setBy: 'Admin',
      updatedAt: '2025-01-01 00:00:00',
    },
  }
  const editButton = () => screen.queryByRole('button', { name: /edit committee notes/i })
  // The jsdom link click would try to navigate; swallow the default action.
  function stopNavigation() {
    const handler = (e: Event) => e.preventDefault()
    document.addEventListener('click', handler)
    return () => document.removeEventListener('click', handler)
  }
  function renderAs(isAdmin: boolean) {
    return render(
      <CustomFieldsSection fields={[TEXT_FIELD]} billId="1" values={LINK_VALUES} isAdmin={isAdmin} onUpdate={vi.fn()} />,
    )
  }

  it('does not enter edit mode when a link in the value is clicked', async () => {
    const stop = stopNavigation()
    const user = userEvent.setup()
    renderAs(true)
    await user.click(screen.getByRole('link', { name: 'first' }))
    expect(editButton()).toBeInTheDocument()
    stop()
  })

  it('treats each of several links the same', async () => {
    const stop = stopNavigation()
    const user = userEvent.setup()
    renderAs(true)
    await user.click(screen.getByRole('link', { name: 'first' }))
    await user.click(screen.getByRole('link', { name: 'second' }))
    expect(editButton()).toBeInTheDocument()
    stop()
  })

  it('still enters edit mode when the value outside a link is clicked', async () => {
    const user = userEvent.setup()
    renderAs(true)
    await user.click(screen.getByText('details'))
    expect(editButton()).not.toBeInTheDocument()
  })

  it('still enters edit mode when the button itself is clicked', async () => {
    const user = userEvent.setup()
    renderAs(true)
    await user.click(editButton()!)
    expect(editButton()).not.toBeInTheDocument()
  })

  it('still enters edit mode from Enter on the focused field', async () => {
    const user = userEvent.setup()
    renderAs(true)
    editButton()!.focus()
    await user.keyboard('{Enter}')
    expect(editButton()).not.toBeInTheDocument()
  })

  it('still enters edit mode from Space on the focused field', async () => {
    const user = userEvent.setup()
    renderAs(true)
    editButton()!.focus()
    await user.keyboard(' ')
    expect(editButton()).not.toBeInTheDocument()
  })

  it('leaves the members view unchanged: links render with no edit button', () => {
    renderAs(false)
    expect(editButton()).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'first' })).toHaveAttribute('href', 'https://example.com/one')
  })
})
