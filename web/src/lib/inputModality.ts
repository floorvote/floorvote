/**
 * Whether the reader's last input was a pointer (mouse, pen, or touch) rather than a key. Listens in the capture
 * phase on the document, so an element's own handlers can't hide the input from it. Before any input it says
 * keyboard, so a focus ring is never wrongly hidden.
 */
let pointer = false

if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => { pointer = true }, true)
  document.addEventListener('keydown', () => { pointer = false }, true)
}

export function lastInputWasPointer(): boolean {
  return pointer
}
