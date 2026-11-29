// Cell class mapping files: a small table that names a class for each cell of
// a segmentation imported earlier. Segmentation and classification are
// separate steps in most pipelines (the class is only known after
// measuring the segmented cells), so the class can arrive later in its own
// file instead of a second, much larger GeoJSON. Applying a mapping to the
// annotation document lives in `app/lib/importedSegmentationAnnotations.ts`;
// this module only reads files and is UI independent.
//
// Accepted shapes:
//   CSV / TSV / semicolon separated, with or without a header row:
//     cell_id,class[,color]
//     15250,Tumor,#e11d48
//   JSON:
//     { "15250": "Tumor", "cell15251": { "name": "Stroma", "color": [0, 128, 0] } }
//     [{ "id": 15250, "class": "Tumor" }, ...]
//
// Without a header the first column is the cell and the second the class.

export type Rgb = [number, number, number]

export type CellClassEntry = {
  name: string
  color: Rgb | null
}

export type CellClassMapping = {
  // Keyed by `normalizeCellId`.
  classes: ReadonlyMap<string, CellClassEntry>
  // Rows without a cell ID or a class name, reported to the user.
  skippedRows: number
}

const DELIMITED_EXTENSIONS = /\.(csv|tsv|txt)$/i

export function isCellClassTableFile(file: File) {
  return DELIMITED_EXTENSIONS.test(file.name)
}

// One key for every spelling of a numeric cell ID: "cell15250", "Cell_15250",
// "15250", "015250" and the "15250.0" that pandas writes for an integer
// column holding NaN all name the same cell. Other IDs (QuPath's UUIDs) are
// compared case-insensitively as they are.
export function normalizeCellId(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? normalizeCellId(String(value)) : null
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const numeric = /^(?:cell[-_ ]?)?0*(\d+)(?:\.0+)?$/i.exec(trimmed)
  if (numeric) return numeric[1] || '0'
  return trimmed.toLowerCase()
}

// Header names compared after lower-casing and folding spaces and hyphens
// into underscores. "label" is ambiguous: segmentation masks call their
// cell IDs labels, and annotation tools call classes labels. It names the
// cell when another column names the class, and the class otherwise.
const ID_COLUMNS = [
  'id', 'cell_id', 'cellid', 'cell', 'object_id', 'objectid', 'object',
  'feature_id', 'featureid', 'cell_label', 'label_id', 'mask_label', 'index',
  'cell_index', 'uuid', 'name', 'label',
]
const CLASS_COLUMNS = [
  'class', 'classification', 'class_name', 'classname', 'cell_class',
  'cell_type', 'celltype', 'type', 'phenotype', 'pheno', 'cluster',
  'cluster_label', 'cluster_name',
  'annotation', 'category', 'leiden', 'louvain',
]
const COLOR_COLUMNS = ['color', 'colour', 'class_color', 'class_colour', 'hex', 'rgb']

function headerKey(name: string) {
  return name.trim().toLowerCase().replace(/[\s-]+/g, '_')
}

function findColumn(headers: readonly string[], names: readonly string[], skip: number[]) {
  for (const name of names) {
    const index = headers.indexOf(name)
    if (index >= 0 && !skip.includes(index)) return index
  }
  return -1
}

type Columns = { id: number; name: number; color: number }

function chooseColumns(rawHeaders: readonly string[]): Columns | null {
  const headers = rawHeaders.map(headerKey)
  const color = findColumn(headers, COLOR_COLUMNS, [])
  let name = findColumn(headers, CLASS_COLUMNS, [color])
  let id = findColumn(headers, ID_COLUMNS.filter((key) => key !== 'label' || name >= 0), [name, color])
  if (name < 0 && id < 0) return null
  if (name < 0) name = findColumn(headers, ['label'], [id, color])
  if (id < 0) id = headers.findIndex((_, index) => index !== name && index !== color)
  if (name < 0) name = headers.findIndex((_, index) => index !== id && index !== color)
  return id >= 0 && name >= 0 ? { id, name, color } : null
}

// "#e11d48", "e11d48", "#f00", "225,29,72", "[225, 29, 72]", "rgb(225 29 72)"
// or QuPath's packed integer, which is ARGB and often negative.
export function parseClassColor(value: unknown): Rgb | null {
  if (Array.isArray(value)) {
    if (value.length < 3) return null
    const rgb = value.slice(0, 3).map(Number)
    return rgb.every((channel) => Number.isFinite(channel) && channel >= 0 && channel <= 255)
      ? rgb.map(Math.round) as Rgb
      : null
  }
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) return null
    const packed = value >>> 0
    return [(packed >> 16) & 255, (packed >> 8) & 255, packed & 255]
  }
  if (typeof value !== 'string') return null
  const text = value.trim()
  const hex = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(text)
  if (hex) {
    const digits = hex[1].length === 3
      ? hex[1].split('').map((digit) => digit + digit).join('')
      : hex[1]
    return [0, 2, 4].map((offset) => parseInt(digits.slice(offset, offset + 2), 16)) as Rgb
  }
  if (/^-?\d+$/.test(text)) return parseClassColor(Number(text))
  const parts = text.replace(/^rgba?\(|^\[|[\])]$/gi, '').split(/[\s,;]+/).filter(Boolean)
  return parts.length >= 3 ? parseClassColor(parts) : null
}

// RFC 4180 fields: quoted fields may hold the delimiter, doubled quotes and
// line breaks. Blank lines are dropped.
function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index++
        } else {
          quoted = false
        }
      } else {
        field += char
      }
      continue
    }
    if (char === '"' && field === '') {
      quoted = true
    } else if (char === delimiter) {
      row.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++
      row.push(field)
      if (row.some((cell) => cell.trim() !== '')) rows.push(row)
      row = []
      field = ''
    } else {
      field += char
    }
  }
  row.push(field)
  if (row.some((cell) => cell.trim() !== '')) rows.push(row)
  return rows
}

// The delimiter that splits the first line into the most columns, ignoring
// quoted text. Comma wins ties, so a one-column file still parses.
function detectDelimiter(text: string): string {
  const firstLine = text.slice(0, text.search(/\r?\n|$/)).replace(/"[^"]*"/g, '')
  let best = ','
  let bestCount = 0
  for (const delimiter of [',', '\t', ';']) {
    const count = firstLine.split(delimiter).length - 1
    if (count > bestCount) {
      best = delimiter
      bestCount = count
    }
  }
  return best
}

function looksLikeCellId(value: string | undefined) {
  return value !== undefined && /^(?:cell[-_ ]?)?\d+(?:\.0+)?$/i.test(value.trim())
}

function addEntry(
  classes: Map<string, CellClassEntry>,
  id: unknown,
  name: unknown,
  color: unknown,
): boolean {
  const key = normalizeCellId(id)
  const className = typeof name === 'number' ? String(name) : typeof name === 'string' ? name.trim() : ''
  if (!key || !className) return false
  // A repeated cell takes its last row, as a later edit of a table would.
  classes.set(key, { name: className, color: parseClassColor(color) })
  return true
}

function parseTable(text: string): CellClassMapping {
  const rows = parseDelimited(text.replace(/^\uFEFF/, ''), detectDelimiter(text))
  if (rows.length === 0) throw new Error('The class file is empty')
  const header = chooseColumns(rows[0])
  // No known column names: a header row is still likely when its first cell
  // is not an ID but the next row's is ("Object,Phenotype" above "15,Tumor").
  const hasHeader = header !== null ||
    (!looksLikeCellId(rows[0][0]) && looksLikeCellId(rows[1]?.[0]))
  const columns = header ?? { id: 0, name: 1, color: -1 }
  if (rows[0].length < 2) {
    throw new Error('The class file needs a cell ID column and a class column')
  }
  const classes = new Map<string, CellClassEntry>()
  let skippedRows = 0
  for (const row of hasHeader ? rows.slice(1) : rows) {
    const added = addEntry(
      classes,
      row[columns.id],
      row[columns.name],
      columns.color >= 0 ? row[columns.color] : undefined,
    )
    if (!added) skippedRows++
  }
  return { classes, skippedRows }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// A JSON entry's class: a name, or an object that names it (QuPath's own
// `classification` shape included).
function entryName(value: unknown): unknown {
  if (!isRecord(value)) return value
  const nested = isRecord(value.classification) ? value.classification : value
  const keys = Object.keys(nested)
  const key = findColumn(keys.map(headerKey), [...CLASS_COLUMNS, 'name', 'label'], [])
  return key >= 0 ? nested[keys[key]] : undefined
}

function entryColor(value: unknown): unknown {
  if (!isRecord(value)) return undefined
  const nested = isRecord(value.classification) ? value.classification : value
  const keys = Object.keys(nested)
  const key = findColumn(keys.map(headerKey), COLOR_COLUMNS, [])
  return key >= 0 ? nested[keys[key]] : undefined
}

// Null when the JSON is not a class mapping, so the caller can say what it
// expected instead.
export function cellClassMappingFromJson(value: unknown): CellClassMapping | null {
  const classes = new Map<string, CellClassEntry>()
  let skippedRows = 0
  if (Array.isArray(value)) {
    if (!value.every(isRecord)) return null
    for (const record of value) {
      const keys = Object.keys(record)
      const columns = chooseColumns(keys)
      if (!columns) {
        skippedRows++
        continue
      }
      const name = record[keys[columns.name]]
      const added = addEntry(
        classes,
        record[keys[columns.id]],
        isRecord(name) ? entryName(name) : name,
        columns.color >= 0 ? record[keys[columns.color]] : entryColor(name),
      )
      if (!added) skippedRows++
    }
  } else if (isRecord(value)) {
    if (value.type === 'FeatureCollection') return null
    for (const [id, entry] of Object.entries(value)) {
      if (!addEntry(classes, id, entryName(entry), entryColor(entry))) skippedRows++
    }
  } else {
    return null
  }
  return classes.size > 0 ? { classes, skippedRows } : null
}

export function parseCellClassTable(text: string): CellClassMapping {
  const mapping = parseTable(text)
  if (mapping.classes.size === 0) {
    throw new Error('The class file has no rows with both a cell ID and a class')
  }
  return mapping
}
