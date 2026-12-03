import { describe, it, expect } from 'vitest'
import { lastInputWasPointer } from './inputModality'

describe('the last kind of input', () => {
  it('is the keyboard before any input, so a ring is never wrongly hidden', () => {
    expect(lastInputWasPointer()).toBe(false)
  })

  it('is a pointer after a pointer press', () => {
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(lastInputWasPointer()).toBe(true)
  })

  it('is the keyboard again after a key press', () => {
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(lastInputWasPointer()).toBe(false)
  })

  it('counts input on any element, before the element\'s own handlers can stop it', () => {
    const button = document.createElement('button')
    button.addEventListener('pointerdown', e => e.stopPropagation())
    document.body.appendChild(button)
    button.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(lastInputWasPointer()).toBe(true)
    button.remove()
  })
})
