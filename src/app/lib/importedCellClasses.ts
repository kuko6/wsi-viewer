import type { CellClassMapping, Rgb } from '../../lib/cellClasses'
import { normalizeCellId } from '../../lib/cellClasses'
import { formatClassificationName, getUniqueSegmentationColor } from '../../lib/geojson'
import type { ImageAnnotation } from '../../types'
import {
  importedSegmentationGroupKey,
  importedSegmentationObjectIndex,
  importedSegmentationPairKey,
} from './importedSegmentationAnnotations'

// Applies a cell class mapping (lib/cellClasses.ts) to an imported
// segmentation. A class is stored exactly as a GeoJSON file would carry it,
// as `classification: { name, color }` in the cell's and its nucleus's source
// properties, so Color by Class, the legend, class visibility and the
// QuPath-style export need nothing new, and a re-exported file opens with
// its classes in QuPath.

export type ImportedClassification = { name: string; color: number[] }

export type CellClassAssignment = {
  groupKey: string
  // Every part of every matched cell and nucleus, by annotation id.
  updates: ReadonlyMap<string, ImportedClassification>
  labeledObjects: number
  totalObjects: number
  // Mapping rows whose cell is not in the group.
  unmatchedIds: number
  classCount: number
}

// Distinct hues that read on black fluorescence and on pale brightfield
// (Trubetskoy's 20 distinct colors without the darkest and palest). Past
// these, golden angle hues as Per cell uses.
const CLASS_PALETTE: readonly Rgb[] = [
  [230, 25, 75], [60, 180, 75], [255, 225, 25], [0, 130, 200],
  [245, 130, 48], [145, 30, 180], [70, 240, 240], [240, 50, 230],
  [210, 245, 60], [250, 190, 212], [0, 128, 128], [220, 190, 255],
  [170, 110, 40], [170, 255, 195], [255, 215, 180], [128, 128, 0],
]

function colorKey(color: readonly number[]) {
  return `${color[0]}-${color[1]}-${color[2]}`
}

// The keys a mapping row may use for one imported object: its source feature
// id, or its 1-based position when the file had no ids (the number in the
// "Cell N" name the list shows), then the feature's own name.
function objectCandidates(annotation: ImageAnnotation): string[] {
  const properties = annotation.sourceProperties
  const candidates: string[] = []
  const sourceId = properties?.sourceFeatureId
  if (typeof sourceId === 'string') {
    const key = normalizeCellId(sourceId)
    if (key) candidates.push(key)
  } else {
    const index = importedSegmentationObjectIndex(annotation)
    if (index !== null) candidates.push(String(index + 1))
  }
  const name = normalizeCellId(properties?.name)
  if (name && !candidates.includes(name)) candidates.push(name)
  return candidates
}

type GroupMatch = {
  members: ImageAnnotation[]
  // Pair key -> mapping key, for the objects the mapping names.
  matched: Map<string, string>
  objects: Set<string>
}

function matchGroups(
  annotations: readonly ImageAnnotation[],
  mapping: CellClassMapping,
): Map<string, GroupMatch> {
  const groups = new Map<string, GroupMatch>()
  for (const annotation of annotations) {
    const groupKey = importedSegmentationGroupKey(annotation.collectionId)
    const pairKey = importedSegmentationPairKey(annotation)
    if (!groupKey || !pairKey) continue
    let group = groups.get(groupKey)
    if (!group) {
      group = { members: [], matched: new Map(), objects: new Set() }
      groups.set(groupKey, group)
    }
    group.members.push(annotation)
    group.objects.add(pairKey)
    // A cell and its nucleus resolve once, from whichever part names it:
    // only cells keep the feature's name.
    if (group.matched.has(pairKey)) continue
    const key = objectCandidates(annotation).find((candidate) =>
      mapping.classes.has(candidate),
    )
    if (key) group.matched.set(pairKey, key)
  }
  return groups
}

// One color per class name: the file's own, else the color a class of that
// name already has in the group (so adding a few cells to Tumor keeps Tumor's
// color), else the next free palette color. Classes are told apart by color
// (see segmentationClassKey), so two names never share one: a clash moves the
// later name by one step of blue, which no one can see.
function assignClassColors(
  members: readonly ImageAnnotation[],
  names: ReadonlySet<string>,
  mapping: CellClassMapping,
): Map<string, Rgb> {
  const existingByName = new Map<string, Rgb>()
  const used = new Map<string, string>()
  for (const annotation of members) {
    const classification = annotation.sourceProperties?.classification
    const color = classification?.color
    if (!Array.isArray(color) || color.length < 3) continue
    const rgb = [color[0], color[1], color[2]] as Rgb
    const name = typeof classification?.name === 'string'
      ? formatClassificationName(classification.name)
      : ''
    if (name && !existingByName.has(name)) existingByName.set(name, rgb)
    if (!used.has(colorKey(rgb))) used.set(colorKey(rgb), name)
  }
  const fileColors = new Map<string, Rgb>()
  for (const entry of mapping.classes.values()) {
    if (entry.color && !fileColors.has(entry.name)) fileColors.set(entry.name, entry.color)
  }
  const colors = new Map<string, Rgb>()
  const claim = (name: string, color: Rgb) => {
    const next: Rgb = [...color]
    while (used.has(colorKey(next)) && used.get(colorKey(next)) !== name) {
      next[2] = next[2] < 255 ? next[2] + 1 : 0
    }
    used.set(colorKey(next), name)
    colors.set(name, next)
  }
  // Fixed colors first, so a palette pick never takes one a later name needs.
  const pending: string[] = []
  for (const name of names) {
    const fixed = fileColors.get(name) ?? existingByName.get(name)
    if (fixed) claim(name, fixed)
    else pending.push(name)
  }
  let paletteIndex = 0
  for (const name of pending) {
    let color: Rgb
    do {
      color = paletteIndex < CLASS_PALETTE.length
        ? CLASS_PALETTE[paletteIndex]
        : getUniqueSegmentationColor(paletteIndex).slice(0, 3) as Rgb
      paletteIndex++
    } while (used.has(colorKey(color)) && paletteIndex < 4096)
    claim(name, color)
  }
  return colors
}

// `groupKey` aims the mapping at one imported group (its display settings);
// without it the mapping goes to the group whose cells it names most often.
// Null when no imported cell matches.
export function assignCellClasses(
  annotations: readonly ImageAnnotation[],
  mapping: CellClassMapping,
  groupKey: string | null,
): CellClassAssignment | null {
  const groups = matchGroups(annotations, mapping)
  let targetKey = groupKey
  if (targetKey === null) {
    let best = 0
    for (const [key, group] of groups) {
      if (group.matched.size > best) {
        best = group.matched.size
        targetKey = key
      }
    }
  }
  const target = targetKey === null ? undefined : groups.get(targetKey)
  if (!target || targetKey === null || target.matched.size === 0) return null

  const names = new Set<string>()
  for (const key of target.matched.values()) names.add(mapping.classes.get(key)!.name)
  const colors = assignClassColors(target.members, names, mapping)

  const updates = new Map<string, ImportedClassification>()
  // One object per class, shared by its members: equal classifications are
  // the same value, and this keeps a 100k cell update small.
  const classifications = new Map<string, ImportedClassification>()
  for (const [name, color] of colors) classifications.set(name, { name, color })
  for (const annotation of target.members) {
    const key = target.matched.get(importedSegmentationPairKey(annotation)!)
    if (!key) continue
    updates.set(annotation.id, classifications.get(mapping.classes.get(key)!.name)!)
  }
  const usedKeys = new Set(target.matched.values())
  return {
    groupKey: targetKey,
    updates,
    labeledObjects: target.matched.size,
    totalObjects: target.objects.size,
    unmatchedIds: mapping.classes.size - usedKeys.size,
    classCount: names.size,
  }
}
