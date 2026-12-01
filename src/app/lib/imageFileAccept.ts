import { OPENSLIDE_EXTENSIONS } from '../../lib/imageLoaders/openSlide'

// File types offered by the "Open image" pickers (empty split, tab bar `+`,
// title bar). The native File menu has its own filters in electron/main.ts.
export const IMAGE_FILE_ACCEPT = [
  'tif',
  'tiff',
  'ome.tif',
  'ome.tiff',
  'png',
  'jpg',
  'jpeg',
  ...OPENSLIDE_EXTENSIONS,
]
  .map((extension) => `.${extension}`)
  .join(',')

// The annotation pickers (Annotations' Import…, the pane menus' Import
// segmentation…): GeoJSON, plus cell class files for a segmentation imported
// earlier (lib/cellClasses.ts). A group's Import classes… takes only the
// latter.
export const CELL_CLASS_FILE_ACCEPT =
  '.csv,.tsv,.txt,.json,text/csv,text/tab-separated-values,application/json'
export const ANNOTATION_FILE_ACCEPT =
  `.geojson,application/geo+json,${CELL_CLASS_FILE_ACCEPT}`
