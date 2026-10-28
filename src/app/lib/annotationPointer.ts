import type { AnnotationPoint } from '../../types'

export type DeckInteractionEvent = {
  srcEvent?: Event
}

export type AnnotationPointerInfo<T = unknown> = {
  coordinate?: number[] | null
  x?: number
  y?: number
  object?: T | null
}

export function validAnnotationPoint(
  coordinate?: number[] | null,
): AnnotationPoint | null {
  if (
    !coordinate ||
    !Number.isFinite(coordinate[0]) ||
    !Number.isFinite(coordinate[1])
  ) {
    return null
  }
  return [coordinate[0], coordinate[1]]
}

export function isRightButtonEvent(event?: Event): boolean {
  if (!event || (!('button' in event) && !('buttons' in event))) return false
  const button = 'button' in event ? event.button : undefined
  const buttons = 'buttons' in event ? event.buttons : undefined
  return button === 2 || (typeof buttons === 'number' && (buttons & 2) !== 0)
}

export function hasAlternateModifier(event?: Event): boolean {
  return Boolean(event && 'altKey' in event && event.altKey)
}
