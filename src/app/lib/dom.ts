// Whether a key event's target is a field that keeps its keys (typing, its
// own Escape, Enter and undo), so a shortcut must leave the key alone.
// instanceof also works for a floating window's elements
// (lib/crossWindowDom.ts).
export function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  )
}
