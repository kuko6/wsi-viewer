// The renderer has no Node access, so the platform comes from the browser.
// macOS gets an inset title bar (electron/main.ts) and ⌘ shortcuts.
export const IS_MAC = /Mac/i.test(navigator.platform)

// A native menu accelerator ("CmdOrCtrl+Shift+\\") as the platform shows it,
// so tooltips spell shortcuts exactly like the menu bar does.
export function shortcutLabel(accelerator: string): string {
  const keys = accelerator.split('+')
  if (!IS_MAC) return keys.map((key) => (key === 'CmdOrCtrl' ? 'Ctrl' : key)).join('+')
  const symbols: Record<string, string> = {
    CmdOrCtrl: '⌘',
    Shift: '⇧',
    Alt: '⌥',
    Ctrl: '⌃',
  }
  // macOS lists modifiers as ⌃⌥⇧⌘ followed by the key.
  const order = ['Ctrl', 'Alt', 'Shift', 'CmdOrCtrl']
  const modifiers = keys.slice(0, -1).sort(
    (left, right) => order.indexOf(left) - order.indexOf(right),
  )
  const key = keys[keys.length - 1]
  return [...modifiers.map((modifier) => symbols[modifier] ?? modifier), key === 'Enter' ? '↩' : key].join('')
}

// "Split Right (⌘\)" for a tooltip.
export function withShortcut(label: string, accelerator?: string): string {
  return accelerator ? `${label} (${shortcutLabel(accelerator)})` : label
}

// Pane > Maximize Pane in electron/main.ts; the tab bar's Restore button
// quotes it.
export const MAXIMIZE_PANE_ACCELERATOR = 'CmdOrCtrl+Shift+Enter'
