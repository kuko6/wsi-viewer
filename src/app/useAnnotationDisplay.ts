import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { UNCLASSIFIED_KEY } from '../lib/geojson'
import { WHOLE_SLIDE_NUCLEI_COLLECTION_ID, type ImageAnnotation } from '../types'
import {
  WHOLE_SLIDE_NUCLEI_GROUP_LABEL,
  groupDisplayAnnotations,
  type AnnotationDisplayGroup,
} from './lib/annotationGroups'
import {
  foldImportedRows,
  importedSegmentationKind,
} from './lib/importedSegmentationAnnotations'
import {
  annotationClassKey,
  annotationGroupKey,
  classSubgroupKey,
  annotationVisibleInDisplay,
  createAnnotationStyleResolver,
  effectiveColorMode,
  groupDisplayFor,
  importedGroupDefault,
  summarizeAnnotationClasses,
  type AnnotationClassSummary,
  type AnnotationDisplayDefaults,
  type AnnotationDisplaySettings,
  type AnnotationGroupColorMode,
  type AnnotationGroupDisplay,
  type Rgb,
} from './model/annotationDisplay'

export type AnnotationGroupView = {
  group: AnnotationDisplayGroup
  display: AnnotationGroupDisplay
  // What the settings UI shows as pressed; differs from `display.colorBy`
  // only for an imported group without classes (see `effectiveColorMode`).
  colorBy: AnnotationGroupColorMode
  // The group's list rows after its Cells/Nuclei filter. Hidden classes stay
  // listed (dimmed in their subgroup) so they can be shown again. With both
  // shown, an imported cell's row stands for its nucleus too.
  listed: ImageAnnotation[]
  // A row's folded nucleus, and each folded nucleus's row (see
  // foldImportedRows). Empty unless an imported group shows both.
  nucleusOfRow: ReadonlyMap<string, ImageAnnotation>
  rowOf: ReadonlyMap<string, string>
  // Imported groups only; empty for hand drawn and Smart Click groups.
  classes: AnnotationClassSummary[]
  hasClasses: boolean
  cellCount: number
  nucleusCount: number
  // Everything the group holds. Equals `group.annotations.length` except for
  // the whole image nuclei, which are mostly chunks, not annotations.
  memberCount: number
}

export type AnnotationDisplayActions = {
  updateGroup: (groupKey: string, patch: Partial<AnnotationGroupDisplay>) => void
  setGroupVisible: (groupKey: string, visible: boolean) => void
  setClassVisible: (groupKey: string, classKey: string, visible: boolean) => void
  // ⌥ click on a class eye (or a double click in the legend): show only that
  // class, or everything again when it already is the only visible one (the
  // layers-panel convention). `judgedFrom` is the hidden set to make that
  // call on, when it is not the current one: a double click's first click
  // has already toggled the class.
  isolateClass: (
    groupKey: string,
    classKey: string,
    judgedFrom?: ReadonlySet<string>,
  ) => void
  showAllClasses: (groupKey: string) => void
  hideAllClasses: (groupKey: string) => void
  setClassColor: (groupKey: string, classKey: string, color: Rgb) => void
  resetClassColors: (groupKey: string) => void
}

type ImportedListCacheEntry = {
  all: ImageAnnotation[]
  show: AnnotationGroupDisplay['show']
  listed: ImageAnnotation[]
  nucleusOfRow: ReadonlyMap<string, ImageAnnotation>
  rowOf: ReadonlyMap<string, string>
  classes: AnnotationClassSummary[]
}

const NO_FOLDED_NUCLEI: ReadonlyMap<string, ImageAnnotation> = new Map()
const NO_ROWS: ReadonlyMap<string, string> = new Map()

// groupOpen key for an imported cell row whose nucleus row is shown under it.
export function cellRowOpenKey(cellId: string): string {
  return `cell-row:${cellId}`
}

// Class subgroups and imported cell rows: what Collapse all closes first.
function isInnerOpenKey(key: string): boolean {
  return key.startsWith('cell-row:') || key.includes('\u0000class:')
}

function sameItems<T>(left: readonly T[], right: readonly T[]) {
  return left.length === right.length &&
    left.every((item, index) => item === right[index])
}

// Pane-local display settings for annotation groups (outline/fill, opacity,
// coloring, class visibility) plus the derived views the list, legend and
// viewer read. Like channels, these belong to the split, not the image
// session: two mirrors share annotations but may style them differently.
export function useAnnotationDisplay(args: {
  sessionId: string | null
  annotations: ImageAnnotation[]
  wholeSlideNucleusCount: number
  selectedAnnotationId: string | null
  selectAnnotation: (id: string | null) => void
}) {
  const { annotations, selectAnnotation, selectedAnnotationId, sessionId } = args
  const [settings, setSettings] = useState<AnnotationDisplaySettings>(() => new Map())
  const [legendGroupKey, setLegendGroupKey] = useState<string | null>(null)
  const [legendHidden, setLegendHidden] = useState(false)
  // Which groups and class subgroups are expanded in the annotation list.
  // Kept here, per pane, rather than in the list itself, which unmounts
  // whenever the inspector closes or another pane takes focus: a collapsed
  // group stays collapsed when you come back.
  const [groupOpen, setGroupOpenState] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  )
  const groupOpenRef = useRef(groupOpen)
  groupOpenRef.current = groupOpen
  // The groupOpen keys the current selection expanded, each with its state
  // before (undefined: never set, so the group's default). The next selection
  // elsewhere folds them back.
  const autoOpenedRef = useRef<ReadonlyMap<string, boolean | undefined>>(new Map())
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const annotationsRef = useRef(annotations)
  annotationsRef.current = annotations
  const selectedIdRef = useRef(selectedAnnotationId)
  selectedIdRef.current = selectedAnnotationId
  const classCacheRef = useRef(new Map<string, ImportedListCacheEntry>())

  useEffect(() => {
    setSettings(new Map())
    setLegendGroupKey(null)
    setLegendHidden(false)
    setGroupOpenState(new Map())
    autoOpenedRef.current = new Map()
    classCacheRef.current = new Map()
  }, [sessionId])

  const displayGroups = useMemo(
    () => groupDisplayAnnotations(annotations),
    [annotations],
  )

  const groups = useMemo<AnnotationGroupView[]>(() => {
    const previousCache = classCacheRef.current
    const nextCache = new Map<string, ImportedListCacheEntry>()
    const views = displayGroups.map((group) => {
      const stored = settings.get(group.key)
      const show = stored?.show ?? 'both'
      let cellCount = 0
      let nucleusCount = 0
      for (const annotation of group.annotations) {
        const kind = importedSegmentationKind(annotation.collectionId)
        if (kind === 'cell') cellCount++
        else if (kind === 'nucleus') nucleusCount++
      }
      let listed = group.annotations
      let nucleusOfRow = NO_FOLDED_NUCLEI
      let rowOf = NO_ROWS
      let classes: AnnotationClassSummary[] = []
      if (group.kind === 'imported') {
        // Pointer-frame edits elsewhere in the document rebuild every group
        // array; reuse the rows and class enumeration while this group's
        // members are unchanged so large imports do not re-bucket each frame.
        const cached = previousCache.get(group.key)
        let entry: ImportedListCacheEntry
        if (
          cached &&
          cached.show === show &&
          sameItems(cached.all, group.annotations)
        ) {
          entry = { ...cached, all: group.annotations }
        } else {
          const fold = show === 'both'
            ? foldImportedRows(group.annotations)
            : {
                rows: group.annotations.filter((annotation) =>
                  importedSegmentationKind(annotation.collectionId) === show,
                ),
                nucleusOfRow: NO_FOLDED_NUCLEI,
                rowOf: NO_ROWS,
              }
          entry = {
            all: group.annotations,
            show,
            listed: fold.rows,
            nucleusOfRow: fold.nucleusOfRow,
            rowOf: fold.rowOf,
            classes: summarizeAnnotationClasses(group.annotations, fold.rows),
          }
        }
        nextCache.set(group.key, entry)
        listed = entry.listed
        nucleusOfRow = entry.nucleusOfRow
        rowOf = entry.rowOf
        classes = entry.classes
      }
      const hasClasses = classes.some((entry) => entry.key !== UNCLASSIFIED_KEY)
      const display = stored ?? (
        group.kind === 'imported'
          ? importedGroupDefault(hasClasses, cellCount > 0 && nucleusCount > 0)
          : groupDisplayFor(settings, group.key)
      )
      return {
        group,
        display,
        colorBy: effectiveColorMode(display, hasClasses),
        listed,
        nucleusOfRow,
        rowOf,
        classes,
        hasClasses,
        cellCount,
        nucleusCount,
        memberCount: group.annotations.length,
      }
    })
    classCacheRef.current = nextCache
    return views
  }, [displayGroups, settings])

  // The whole image nuclei group is listed by WholeSlideAnnotationCollection,
  // not with the others, but takes display settings the same way.
  const wholeSlideAnnotations = useMemo(
    () => annotations.filter(
      (annotation) => annotation.collectionId === WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
    ),
    [annotations],
  )
  const modelDisplay = groupDisplayFor(settings, WHOLE_SLIDE_NUCLEI_COLLECTION_ID)
  const modelGroup = useMemo<AnnotationGroupView>(() => ({
    group: {
      key: WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
      label: WHOLE_SLIDE_NUCLEI_GROUP_LABEL,
      kind: 'model',
      annotations: wholeSlideAnnotations,
    },
    display: modelDisplay,
    colorBy: modelDisplay.colorBy,
    listed: wholeSlideAnnotations,
    nucleusOfRow: NO_FOLDED_NUCLEI,
    rowOf: NO_ROWS,
    classes: [],
    hasClasses: false,
    cellCount: 0,
    nucleusCount: args.wholeSlideNucleusCount,
    memberCount: args.wholeSlideNucleusCount,
  }), [args.wholeSlideNucleusCount, modelDisplay, wholeSlideAnnotations])

  const groupsRef = useRef(groups)
  groupsRef.current = groups

  // The imported groups' content-aware defaults (see importedGroupDefault)
  // for the viewer and the settings actions. Keyed by a signature so that
  // edits which keep every group's classes and nuclei keep the map, and with
  // it the style resolver, unchanged.
  const defaultsSignature = groups
    .filter((view) => view.group.kind === 'imported')
    .map((view) =>
      `${view.group.key}\u0000${Number(view.hasClasses)}` +
      `${Number(view.cellCount > 0 && view.nucleusCount > 0)}`,
    )
    .join('\u0001')
  const defaults = useMemo<AnnotationDisplayDefaults>(() => {
    const next = new Map<string, AnnotationGroupDisplay>()
    if (!defaultsSignature) return next
    for (const entry of defaultsSignature.split('\u0001')) {
      const [key, flags] = entry.split('\u0000')
      next.set(key, importedGroupDefault(flags[0] === '1', flags[1] === '1'))
    }
    return next
  }, [defaultsSignature])
  const defaultsRef = useRef(defaults)
  defaultsRef.current = defaults

  const setGroupOpen = useCallback((key: string, open: boolean) => {
    // The user's own toggle: the next selection leaves this one alone.
    if (autoOpenedRef.current.has(key)) {
      const autoOpened = new Map(autoOpenedRef.current)
      autoOpened.delete(key)
      autoOpenedRef.current = autoOpened
    }
    setGroupOpenState((current) => {
      if (current.get(key) === open) return current
      return new Map(current).set(key, open)
    })
  }, [])

  // The list's Collapse all works one level per click: while any class
  // subgroup or cell row is open it closes those and leaves the groups as
  // they are; the next click closes every group, the whole image nuclei too.
  // Groups need an explicit false because some default to open (imported
  // ones, short ones).
  const innerGroupsOpen = useMemo(() => {
    for (const [key, open] of groupOpen) {
      if (open && isInnerOpenKey(key)) return true
    }
    return false
  }, [groupOpen])
  const collapseAllGroups = useCallback(() => {
    // Folding back what a selection expanded could reopen a group collapsed
    // here (one open by default comes back when its key is dropped).
    autoOpenedRef.current = new Map()
    setGroupOpenState((current) => {
      const next = new Map<string, boolean>()
      const inner = [...current].some(([key, open]) => open && isInnerOpenKey(key))
      if (inner) {
        for (const [key, open] of current) {
          if (!isInnerOpenKey(key)) next.set(key, open)
        }
        return next
      }
      for (const view of groupsRef.current) next.set(view.group.key, false)
      next.set(WHOLE_SLIDE_NUCLEI_COLLECTION_ID, false)
      return next
    })
  }, [])

  // A newly selected annotation (on the canvas, or in a mirror) expands its
  // group and class subgroup so its row is in the list, and for a folded
  // nucleus its cell's row too. What the previous selection expanded folds
  // back to how it was, unless this one needs it too or the user has toggled
  // it since, so clicking through cells of several classes does not leave
  // every class open. Only on selection changes: reopening the inspector must
  // not undo a collapse.
  useEffect(() => {
    if (!selectedAnnotationId) return
    const selected = annotationsRef.current.find(
      (annotation) => annotation.id === selectedAnnotationId,
    )
    if (!selected) return
    const groupKey = annotationGroupKey(selected)
    const keys = [groupKey]
    const view = groupsRef.current.find((entry) => entry.group.key === groupKey)
    if (view?.hasClasses) {
      keys.push(classSubgroupKey(groupKey, annotationClassKey(selected)))
    }
    const cellRowId = view?.rowOf.get(selected.id)
    if (cellRowId) keys.push(cellRowOpenKey(cellRowId))
    const current = groupOpenRef.current
    const next = new Map(current)
    const opened = new Map<string, boolean | undefined>()
    let changed = false
    for (const [key, before] of autoOpenedRef.current) {
      if (keys.includes(key)) {
        opened.set(key, before)
        continue
      }
      if (before === undefined) next.delete(key)
      else next.set(key, before)
      changed = true
    }
    for (const key of keys) {
      if (opened.has(key) || current.get(key) === true) continue
      opened.set(key, current.get(key))
      next.set(key, true)
      changed = true
    }
    autoOpenedRef.current = opened
    if (changed) setGroupOpenState(next)
  }, [selectedAnnotationId])

  const viewerAnnotations = useMemo(
    () =>
      annotations.filter((annotation) =>
        // Whole image nuclei included: their group's Hide is per split too.
        annotationVisibleInDisplay(
          annotation,
          groupDisplayFor(settings, annotationGroupKey(annotation), defaults),
        ),
      ),
    [annotations, defaults, settings],
  )

  const styleResolver = useMemo(
    () => createAnnotationStyleResolver(settings, defaults),
    [defaults, settings],
  )

  // Hidden things cannot stay selected: deselect when a change hides the
  // selected annotation, so canvas editing never targets an invisible shape.
  const commit = useCallback(
    (next: AnnotationDisplaySettings) => {
      settingsRef.current = next
      setSettings(next)
      const selectedId = selectedIdRef.current
      if (!selectedId) return
      const selected = annotationsRef.current.find(
        (annotation) => annotation.id === selectedId,
      )
      if (
        selected &&
        !annotationVisibleInDisplay(
          selected,
          groupDisplayFor(next, annotationGroupKey(selected), defaultsRef.current),
        )
      ) {
        selectAnnotation(null)
      }
    },
    [selectAnnotation],
  )

  const patchGroup = useCallback(
    (
      groupKey: string,
      patch: (display: AnnotationGroupDisplay) => Partial<AnnotationGroupDisplay>,
      styled = true,
    ) => {
      const current = settingsRef.current
      const display = groupDisplayFor(current, groupKey, defaultsRef.current)
      const next = new Map(current)
      next.set(groupKey, { ...display, ...patch(display) })
      commit(next)
      // The class legend follows the group most recently styled.
      if (styled) setLegendGroupKey(groupKey)
    },
    [commit],
  )

  // Selecting an annotation (from the list or a mirror) reveals its group and
  // class again, matching the earlier group-visibility behavior.
  useEffect(() => {
    if (!selectedAnnotationId) return
    const selected = annotations.find(
      (annotation) => annotation.id === selectedAnnotationId,
    )
    if (!selected) return
    const groupKey = annotationGroupKey(selected)
    const display = groupDisplayFor(settingsRef.current, groupKey, defaultsRef.current)
    const classKey = annotationClassKey(selected)
    if (!display.hidden && !display.hiddenClasses.has(classKey)) return
    const hiddenClasses = new Set(display.hiddenClasses)
    hiddenClasses.delete(classKey)
    const next = new Map(settingsRef.current)
    next.set(groupKey, { ...display, hidden: false, hiddenClasses })
    settingsRef.current = next
    setSettings(next)
  }, [annotations, selectedAnnotationId])

  const actions = useMemo<AnnotationDisplayActions>(() => ({
    updateGroup: (groupKey, patch) => patchGroup(groupKey, () => patch),
    setGroupVisible: (groupKey, visible) =>
      patchGroup(groupKey, () => ({ hidden: !visible }), false),
    setClassVisible: (groupKey, classKey, visible) =>
      patchGroup(groupKey, (display) => {
        const hiddenClasses = new Set(display.hiddenClasses)
        if (visible) hiddenClasses.delete(classKey)
        else hiddenClasses.add(classKey)
        return { hiddenClasses }
      }, false),
    isolateClass: (groupKey, classKey, judgedFrom) =>
      patchGroup(groupKey, (display) => {
        const hidden = judgedFrom ?? display.hiddenClasses
        const view = groupsRef.current.find((entry) => entry.group.key === groupKey)
        const others = (view?.classes ?? [])
          .map((entry) => entry.key)
          .filter((key) => key !== classKey)
        const alreadyIsolated = !hidden.has(classKey) &&
          others.every((key) => hidden.has(key))
        return { hiddenClasses: new Set(alreadyIsolated ? [] : others) }
      }, false),
    showAllClasses: (groupKey) =>
      patchGroup(groupKey, () => ({ hiddenClasses: new Set() }), false),
    // Hides every class but leaves the group itself shown, so classes can
    // be brought back one by one from the legend or the settings.
    hideAllClasses: (groupKey) =>
      patchGroup(groupKey, () => {
        const view = groupsRef.current.find((entry) => entry.group.key === groupKey)
        return {
          hiddenClasses: new Set((view?.classes ?? []).map((entry) => entry.key)),
        }
      }, false),
    setClassColor: (groupKey, classKey, color) =>
      patchGroup(groupKey, (display) => ({
        classColors: { ...display.classColors, [classKey]: color },
      })),
    resetClassColors: (groupKey) =>
      patchGroup(groupKey, () => ({ classColors: {} })),
  }), [patchGroup])

  // One legend per split, for the most recently styled visible group that is
  // colored by class; otherwise the first such group.
  const legendCandidates = groups.filter(
    (view) => !view.display.hidden && view.colorBy === 'class',
  )
  const legendGroup =
    legendCandidates.find((view) => view.group.key === legendGroupKey) ??
    legendCandidates[0] ??
    null

  return {
    groups,
    modelGroup,
    groupOpen,
    setGroupOpen,
    collapseAllGroups,
    innerGroupsOpen,
    viewerAnnotations,
    styleResolver,
    actions,
    legendGroup: legendHidden ? null : legendGroup,
    legendAvailable: legendGroup !== null,
    legendHidden,
    setLegendHidden,
  }
}
