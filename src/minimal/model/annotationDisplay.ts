import {
  DEFAULT_SEGMENTATION_COLOR,
  UNCLASSIFIED_KEY,
  enumerateSegmentationClasses,
  getUniqueSegmentationColor,
  makeSegmentationColorAccessor,
  segmentationClassKey,
} from '../../lib/geojson'
import {
  WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
  type ImageAnnotation,
  SegmentationClass,
  SegmentationColorMode,
  SegmentationFeature,
  SegmentationFillMode,
  SegmentationMode,
} from '../../types'
import {
  annotationDisplayGroupKey,
  annotationGroupKindForKey,
  type AnnotationDisplayGroup,
} from '../lib/annotationGroups'
import {
  importedSegmentationKind,
  importedSegmentationObjectIndex,
} from '../lib/importedSegmentationAnnotations'

export type Rgb = [number, number, number]
export type Rgba = [number, number, number, number]

// Imported segmentation reuses the legacy Single/Class/Unique modes. Manual
// and Smart Click groups instead choose between one display color and the
// color each annotation stores ("own").
export type AnnotationGroupColorMode = SegmentationColorMode | 'own'

// Per-split display state for one annotation group, the annotation analogue of
// a pane's channel settings: mirrored panes share the annotation document but
// each keeps its own copy of this. Nothing here is written to the document or
// to GeoJSON exports.
export type AnnotationGroupDisplay = {
  hidden: boolean
  show: SegmentationMode
  style: SegmentationFillMode
  opacity: number
  colorBy: AnnotationGroupColorMode
  color: Rgb
  // One color for an imported group's nuclei; `color` then colors its cells.
  // Unused by every other group.
  nucleusColor: Rgb
  // Keyed by `segmentationClassKey` (the class's original color tuple), the
  // same key legacy `makeSegmentationColorAccessor` overrides use.
  classColors: Readonly<Record<string, Rgb>>
  hiddenClasses: ReadonlySet<string>
}

export type AnnotationDisplaySettings = ReadonlyMap<string, AnnotationGroupDisplay>

// Design-system canvas colors: `annotation-default` and the eight
// `annotation-preset-*` picker swatches.
export const ANNOTATION_DEFAULT_COLOR: Rgb = [142, 226, 250]
export const ANNOTATION_PRESET_COLORS: readonly { name: string; color: Rgb }[] = [
  { name: 'Cyan', color: ANNOTATION_DEFAULT_COLOR },
  { name: 'Yellow', color: [255, 235, 0] },
  { name: 'Green', color: [74, 222, 128] },
  { name: 'Orange', color: [251, 146, 60] },
  { name: 'Red', color: [248, 113, 113] },
  { name: 'Pink', color: [244, 114, 182] },
  { name: 'Violet', color: [167, 139, 250] },
  { name: 'White', color: [255, 255, 255] },
]

// Outline alpha at 100% opacity matches the committed outline layer's
// historical value; fills use the design system's `opacity-fill`.
const LINE_ALPHA = 230
const OPACITY_FILL = 0.31
const OUTLINE_WIDTH = 1.5
// Nuclei draw as a thinner inner outline (in their own color under One color).
const NUCLEUS_OUTLINE_WIDTH = 1

const NO_HIDDEN_CLASSES: ReadonlySet<string> = new Set()

const IMPORTED_DEFAULT: AnnotationGroupDisplay = Object.freeze({
  hidden: false,
  show: 'both',
  style: 'outline',
  opacity: 1,
  // A file without classes puts every feature in Unclassified, which draws in
  // `segmentation-default`: the same result as One color. The settings UI
  // reports that case as One color (see `effectiveColorMode`).
  colorBy: 'class',
  color: DEFAULT_SEGMENTATION_COLOR,
  nucleusColor: DEFAULT_SEGMENTATION_COLOR,
  classColors: Object.freeze({}),
  hiddenClasses: NO_HIDDEN_CLASSES,
})

// A file whose cells carry nuclei draws them in two colors, so the nuclei
// stand out inside their cells: preset Violet cells and Red nuclei.
const IMPORTED_PAIRED_CELL_COLOR: Rgb = [167, 139, 250]
const IMPORTED_PAIRED_NUCLEUS_COLOR: Rgb = [248, 113, 113]

const DRAWN_DEFAULT: AnnotationGroupDisplay = Object.freeze({
  ...IMPORTED_DEFAULT,
  colorBy: 'own',
  color: ANNOTATION_DEFAULT_COLOR,
  nucleusColor: ANNOTATION_DEFAULT_COLOR,
})

// Whole image nuclei: One color or Per nucleus. Nuclei the user made editable
// keep a stored color but still draw with the group, like the chunks.
const MODEL_DEFAULT: AnnotationGroupDisplay = Object.freeze({
  ...IMPORTED_DEFAULT,
  colorBy: 'single',
  color: ANNOTATION_DEFAULT_COLOR,
  nucleusColor: ANNOTATION_DEFAULT_COLOR,
})

export function defaultGroupDisplay(
  kind: AnnotationDisplayGroup['kind'],
): AnnotationGroupDisplay {
  if (kind === 'imported') return IMPORTED_DEFAULT
  return kind === 'model' ? MODEL_DEFAULT : DRAWN_DEFAULT
}

// Content-aware defaults for groups the user has not styled yet, keyed by
// group key. Only imported groups need them: the key alone cannot tell whether
// a file has classes or nuclei. Changing a setting stores the whole display,
// so a styled group no longer follows its contents.
export type AnnotationDisplayDefaults = ReadonlyMap<string, AnnotationGroupDisplay>

const IMPORTED_PAIRED_DEFAULT: AnnotationGroupDisplay = Object.freeze({
  ...IMPORTED_DEFAULT,
  // Unclassified draws in `segmentation-default` under Class, not in the
  // paired colors, so a classless file starts on One color instead.
  colorBy: 'single',
  color: IMPORTED_PAIRED_CELL_COLOR,
  nucleusColor: IMPORTED_PAIRED_NUCLEUS_COLOR,
})
const IMPORTED_PAIRED_CLASS_DEFAULT: AnnotationGroupDisplay = Object.freeze({
  ...IMPORTED_PAIRED_DEFAULT,
  colorBy: 'class',
})

// Constants, so a default keeps its identity while the group's contents
// change and memoized views and layers stay valid.
export function importedGroupDefault(
  hasClasses: boolean,
  hasNuclei: boolean,
): AnnotationGroupDisplay {
  if (!hasNuclei) return IMPORTED_DEFAULT
  return hasClasses ? IMPORTED_PAIRED_CLASS_DEFAULT : IMPORTED_PAIRED_DEFAULT
}

// The run-wide ordinal at the end of a whole image nucleus id
// (`whole-slide-nuclei:<run>:<ordinal>`), the same number its chunk keeps in
// `ordinals`, so a nucleus keeps its Per nucleus hue once made editable.
export function wholeSlideNucleusOrdinal(annotation: ImageAnnotation): number | null {
  if (annotation.collectionId !== WHOLE_SLIDE_NUCLEI_COLLECTION_ID) return null
  const ordinal = Number(annotation.id.slice(annotation.id.lastIndexOf(':') + 1))
  return Number.isSafeInteger(ordinal) ? ordinal : null
}

// How a model nucleus draws in this split, by its ordinal. Shared by the
// chunk layers (useMinimalWholeSlideSegmentationLayers) and the style
// resolver below, so chunked and editable nuclei always match.
export function modelNucleusColor(display: AnnotationGroupDisplay, ordinal: number): Rgb {
  if (display.colorBy !== 'unique') return display.color
  const [r, g, b] = getUniqueSegmentationColor(ordinal)
  return [r, g, b]
}

export function lineAlpha(display: AnnotationGroupDisplay): number {
  return Math.round(LINE_ALPHA * display.opacity)
}

export function fillAlpha(display: AnnotationGroupDisplay): number | null {
  return display.style === 'filled'
    ? Math.round(255 * OPACITY_FILL * display.opacity)
    : null
}

export function groupDisplayFor(
  settings: AnnotationDisplaySettings,
  groupKey: string,
  defaults?: AnnotationDisplayDefaults,
): AnnotationGroupDisplay {
  return settings.get(groupKey) ?? defaults?.get(groupKey) ??
    defaultGroupDisplay(annotationGroupKindForKey(groupKey))
}

export function effectiveColorMode(
  display: AnnotationGroupDisplay,
  hasClasses: boolean,
): AnnotationGroupColorMode {
  return display.colorBy === 'class' && !hasClasses ? 'single' : display.colorBy
}

// Group keys are pure functions of an annotation, and annotation objects are
// replaced on every edit, so a WeakMap keeps per-frame filtering cheap even
// for tens of thousands of imported cells.
const groupKeyCache = new WeakMap<ImageAnnotation, string>()

export function annotationGroupKey(annotation: ImageAnnotation): string {
  let key = groupKeyCache.get(annotation)
  if (key === undefined) {
    key = annotationDisplayGroupKey(annotation)
    groupKeyCache.set(annotation, key)
  }
  return key
}

const classKeyCache = new WeakMap<object, string>()

export function annotationClassKey(annotation: ImageAnnotation): string {
  const properties = annotation.sourceProperties
  if (!properties) return UNCLASSIFIED_KEY
  let key = classKeyCache.get(properties)
  if (key === undefined) {
    key = segmentationClassKey(properties)
    classKeyCache.set(properties, key)
  }
  return key
}

// The legacy class helpers read GeoJSON features; imported annotations keep
// the original feature properties, so a properties-only stand-in is enough.
const EMPTY_FEATURE = {
  type: 'Feature',
  geometry: null,
  properties: {},
} as unknown as SegmentationFeature
const featureCache = new WeakMap<object, SegmentationFeature>()

function annotationFeature(annotation: ImageAnnotation): SegmentationFeature {
  const properties = annotation.sourceProperties
  if (!properties) return EMPTY_FEATURE
  let feature = featureCache.get(properties)
  if (!feature) {
    feature = {
      type: 'Feature',
      geometry: null,
      properties,
    } as unknown as SegmentationFeature
    featureCache.set(properties, feature)
  }
  return feature
}

// A class subgroup's key in the annotation list (its open state, focus).
export function classSubgroupKey(groupKey: string, classKey: string) {
  return `${groupKey}\u0000class:${classKey}`
}

export function annotationVisibleInDisplay(
  annotation: ImageAnnotation,
  display: AnnotationGroupDisplay,
): boolean {
  if (display.hidden) return false
  if (display.show !== 'both') {
    const kind = importedSegmentationKind(annotation.collectionId)
    if (kind && kind !== display.show) return false
  }
  return display.hiddenClasses.size === 0 ||
    !display.hiddenClasses.has(annotationClassKey(annotation))
}

export type AnnotationClassSummary = SegmentationClass & {
  // Members after the group's Cells/Nuclei filter, in document order. `count`
  // is their number, so a class subgroup's count matches its rows.
  annotations: ImageAnnotation[]
}

// Names and file colors come from the legacy `enumerateSegmentationClasses`
// over every annotation in the group (so switching Cells/Nuclei never renames
// a class); members and counts come from the listed annotations. Sorted by
// count with Unclassified always last.
export function summarizeAnnotationClasses(
  all: readonly ImageAnnotation[],
  listed: readonly ImageAnnotation[],
): AnnotationClassSummary[] {
  const classes = enumerateSegmentationClasses(all.map(annotationFeature))
  const members = new Map<string, ImageAnnotation[]>(
    classes.map((entry) => [entry.key, []]),
  )
  for (const annotation of listed) {
    members.get(annotationClassKey(annotation))?.push(annotation)
  }
  return classes
    .map((entry) => {
      const annotations = members.get(entry.key) ?? []
      return { ...entry, count: annotations.length, annotations }
    })
    .sort((left, right) =>
      Number(left.key === UNCLASSIFIED_KEY) - Number(right.key === UNCLASSIFIED_KEY) ||
      right.count - left.count,
    )
}

export function classColorFor(
  display: AnnotationGroupDisplay,
  entry: SegmentationClass,
): Rgb {
  return display.classColors[entry.key] ?? entry.color
}

export type AnnotationRenderStyle = {
  // Base color for list previews and the selected outline.
  color: Rgb
  // The color is the annotation's own stored one (its group draws "own"
  // colors), so a per-annotation color picker changes what is drawn. Group
  // colors (One color, By class, Per cell) are set in the group's settings.
  ownColor: boolean
  line: Rgba
  fill: Rgba | null
  width: number
}

// Tooltip for a color shown but not editable per annotation (ownColor false).
export const GROUP_COLOR_HINT =
  "Colored by its group: change it in the group's display settings"

export type AnnotationStyleResolver = (
  annotation: ImageAnnotation,
) => AnnotationRenderStyle

type ColorAccessor = ReturnType<typeof makeSegmentationColorAccessor>

// Resolves how one annotation draws in this split. The resolver's identity
// changes only with the display settings, never with document edits, and it
// memoizes per annotation object; deck.gl layers can therefore treat a new
// resolver as their color/style update trigger while unchanged annotations
// keep identical style objects between pointer frames.
export function createAnnotationStyleResolver(
  settings: AnnotationDisplaySettings,
  defaults: AnnotationDisplayDefaults,
): AnnotationStyleResolver {
  const cache = new WeakMap<ImageAnnotation, AnnotationRenderStyle>()
  const accessors = new Map<AnnotationGroupDisplay, ColorAccessor>()
  const accessorFor = (display: AnnotationGroupDisplay) => {
    let accessor = accessors.get(display)
    if (!accessor) {
      accessor = makeSegmentationColorAccessor(
        display.colorBy === 'own' ? 'single' : display.colorBy,
        display.color,
        display.classColors,
        255,
      )
      accessors.set(display, accessor)
    }
    return accessor
  }
  return (annotation) => {
    const cached = cache.get(annotation)
    if (cached) return cached
    const display = groupDisplayFor(settings, annotationGroupKey(annotation), defaults)
    const nucleus = importedSegmentationKind(annotation.collectionId) === 'nucleus'
    let color: Rgb
    const ordinal = wholeSlideNucleusOrdinal(annotation)
    if (ordinal !== null) {
      color = modelNucleusColor(display, ordinal)
    } else if (display.colorBy === 'own') {
      color = annotation.color
    } else if (display.colorBy === 'single') {
      color = nucleus ? display.nucleusColor : display.color
    } else {
      // Per cell seeds the golden-angle hue from the source feature index so
      // a cell and its nucleus share one hue, as in the legacy overlay.
      const index = display.colorBy === 'unique'
        ? importedSegmentationObjectIndex(annotation) ?? 0
        : 0
      const [r, g, b] = accessorFor(display)(annotationFeature(annotation), { index })
      color = [r, g, b]
    }
    const fill = fillAlpha(display)
    const style: AnnotationRenderStyle = {
      color,
      ownColor: ordinal === null && display.colorBy === 'own',
      line: [color[0], color[1], color[2], lineAlpha(display)],
      fill: fill === null ? null : [color[0], color[1], color[2], fill],
      width: nucleus
        ? NUCLEUS_OUTLINE_WIDTH
        : OUTLINE_WIDTH,
    }
    cache.set(annotation, style)
    return style
  }
}
