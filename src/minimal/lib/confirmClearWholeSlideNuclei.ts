import type { MinimalWholeSlideSegmentationController } from '../useMinimalWholeSlideSegmentation'

// Clearing the run's nuclei cannot be undone, so it always asks first.
// Returns whether they were cleared.
export function confirmClearWholeSlideNuclei(
  controller: MinimalWholeSlideSegmentationController,
  count: number,
): boolean {
  if (count === 0 || controller.running) return false
  const confirmed = window.confirm(
    `Clear the whole image segmentation containing ${count.toLocaleString()} nuclei? This cannot be undone.`,
  )
  if (confirmed) controller.clear()
  return confirmed
}
