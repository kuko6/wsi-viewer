import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  MenuItemConstructorOptions,
  protocol,
} from "electron";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createReadStream, type Dirent } from "node:fs";
import { readdir, realpath, stat, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { fromFile } from "geotiff";
import {
  disposeSmartSegmentation,
  prepareSmartSegmentation,
  registerSmartSegmentationIpc,
} from "./smartSegmentation";
import {
  disposeOpenSlide,
  handleOpenSlideProtocol,
  OPENSLIDE_EXTENSIONS,
  registerOpenSlideIpc,
} from "./openSlide";
import {
  disposeAnnotationExports,
  registerAnnotationExportIpc,
} from "./annotationExport";

// Must be called before app.whenReady, hence top-level. The privileges let
// the renderer hit viv-file:// URLs through fetch() and GeoTIFF.js's Range
// requests — same behavior as a remote URL, but the handler streams from
// disk.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "viv-file",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      stream: true,
      corsEnabled: true,
    },
  },
  {
    scheme: "viv-zarr",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      stream: true,
      corsEnabled: true,
    },
  },
  {
    scheme: "viv-ome-companion",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      stream: true,
      corsEnabled: true,
    },
  },
  {
    scheme: "viv-openslide",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

process.env.APP_ROOT = path.join(__dirname, "..");

export const VITE_DEV_SERVER_URL = process.env["VITE_DEV_SERVER_URL"];
export const MAIN_DIST = path.join(process.env.APP_ROOT, "dist-electron");
export const RENDERER_DIST = path.join(process.env.APP_ROOT, "dist");

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, "public")
  : RENDERER_DIST;

let win: BrowserWindow | null;

type LocalResourceRegistration = {
  kind: "file" | "zarr" | "ome-companion";
  id: string;
  url: string;
  name: string;
};

type LocalResourceRecord =
  | {
      kind: "file" | "zarr";
      path: string;
      ownerId: number;
    }
  | {
      kind: "ome-companion";
      metadata: string;
      files: Map<string, string>;
      ownerId: number;
    };

const localResources = new Map<string, LocalResourceRecord>();

type ImageDirectoryEntry = {
  kind: "file" | "zarr";
  id: string;
  name: string;
  relativePath: string;
};

type ImageDirectoryListing = {
  id: string;
  name: string;
  entries: ImageDirectoryEntry[];
  truncated: boolean;
};

type ImageDirectoryRecord = {
  root: string;
  ownerId: number;
  entries: Map<string, { kind: ImageDirectoryEntry["kind"]; path: string }>;
};

const imageDirectories = new Map<string, ImageDirectoryRecord>();
const MAX_IMAGE_DIRECTORY_ENTRIES = 5000;

async function registerLocalResource(
  selectedPath: string,
  ownerId: number,
): Promise<LocalResourceRegistration> {
  if (!path.isAbsolute(selectedPath)) {
    throw new Error("Local resource path must be absolute");
  }
  const resolved = await realpath(selectedPath);
  const info = await stat(resolved);
  const name = path.basename(selectedPath);
  const kind = info.isDirectory() ? "zarr" : info.isFile() ? "file" : null;
  if (!kind) throw new Error("Selected resource must be a file or directory");
  if (kind === "zarr" && !name.toLowerCase().endsWith(".zarr")) {
    throw new Error("Selected directory must end in .zarr");
  }
  const id = randomUUID();
  localResources.set(id, { kind, path: resolved, ownerId });
  return {
    kind,
    id,
    // Viv's plain-TIFF fallback detects the format from the URL suffix before
    // asking GeoTIFF.js to read it. The basename is non-authoritative; the
    // unguessable host remains the capability resolved by the protocol.
    url:
      kind === "file"
        ? `viv-file://${id}/${encodeURIComponent(name)}`
        : `viv-zarr://${id}/`,
    name,
  };
}

function decodeXmlAttribute(value: string): string {
  return value.replace(
    /&(?:#(\d+)|#x([\da-f]+)|amp|apos|gt|lt|quot);/gi,
    (entity, decimal: string | undefined, hex: string | undefined) => {
      if (decimal) return String.fromCodePoint(Number(decimal));
      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
      switch (entity.toLowerCase()) {
        case "&amp;":
          return "&";
        case "&apos;":
          return "'";
        case "&gt;":
          return ">";
        case "&lt;":
          return "<";
        case "&quot;":
          return '"';
        default:
          return entity;
      }
    },
  );
}

async function declaredOmeCompanionFiles(
  filePath: string,
): Promise<{ metadata: string; fileNames: string[] }> {
  const tiff = await fromFile(filePath);
  try {
    const image = await tiff.getImage(0);
    const description = image.fileDirectory.ImageDescription;
    if (
      typeof description !== "string" ||
      !/<(?:[\w-]+:)?OME\b/.test(description)
    ) {
      throw new Error("Selected TIFF has no OME-XML metadata");
    }
    const fileNames = Array.from(
      description.matchAll(/\bFileName\s*=\s*(["'])(.*?)\1/g),
      (match) => decodeXmlAttribute(match[2]),
    );
    return { metadata: description, fileNames };
  } finally {
    await tiff.close();
  }
}

async function registerOmeCompanionSet(
  parentId: string,
  ownerId: number,
): Promise<LocalResourceRegistration> {
  const parent = localResourceForOwner(parentId, ownerId);
  if (!parent || parent.kind !== "file") {
    throw new Error("Parent file registration is invalid or expired");
  }
  const { metadata, fileNames } = await declaredOmeCompanionFiles(
    parent.path,
  );
  if (
    fileNames.length <= 1 ||
    fileNames.length > 64 ||
    new Set(fileNames).size !== fileNames.length
  ) {
    throw new Error("OME companion file list is invalid");
  }

  const parentDirectory = path.dirname(parent.path);
  const files = new Map<string, string>();
  for (const fileName of fileNames) {
    if (
      !fileName ||
      fileName === "." ||
      fileName === ".." ||
      path.isAbsolute(fileName) ||
      /[\\/]/.test(fileName)
    ) {
      throw new Error("OME companion names must be basenames");
    }
    const siblingPath = await realpath(
      path.join(parentDirectory, fileName),
    );
    // OME metadata comes from the selected file, but it is still untrusted
    // renderer input by the time it reaches IPC. Resolve symlinks and require
    // every requested companion to remain beside the authorized parent file.
    if (path.dirname(siblingPath) !== parentDirectory) {
      throw new Error("Sibling file escapes the selected directory");
    }
    const info = await stat(siblingPath);
    if (!info.isFile()) throw new Error("OME companion is not a file");
    files.set(fileName, siblingPath);
  }
  if (!files.has(path.basename(parent.path))) {
    throw new Error("OME companion metadata does not include the selected file");
  }

  const id = randomUUID();
  localResources.set(id, {
    kind: "ome-companion",
    metadata,
    files,
    ownerId,
  });
  return {
    kind: "ome-companion",
    id,
    url: `viv-ome-companion://${id}/metadata.companion.ome`,
    name: path.basename(parent.path),
  };
}

function localResourceForOwner(
  id: string,
  ownerId: number,
): LocalResourceRecord | null {
  const resource = localResources.get(id);
  return resource?.ownerId === ownerId ? resource : null;
}

function releaseLocalResource(id: string, ownerId: number) {
  if (localResourceForOwner(id, ownerId)) localResources.delete(id);
}

function releaseLocalResourcesForOwner(ownerId: number) {
  for (const [id, resource] of localResources) {
    if (resource.ownerId === ownerId) localResources.delete(id);
  }
  for (const [id, directory] of imageDirectories) {
    if (directory.ownerId === ownerId) imageDirectories.delete(id);
  }
}

function isInsideRoot(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep);
}

function relativeDisplayPath(relativePath: string): string {
  return relativePath.split(path.sep).join("/");
}

function isSupportedImageFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return IMAGE_FILTERS[0].extensions.some((extension) =>
    lower.endsWith(`.${extension.toLowerCase()}`),
  );
}

function isSupportedImageDirectoryName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith(".zarr");
}

async function scanImageDirectory(
  selectedPath: string,
  ownerId: number,
): Promise<ImageDirectoryListing> {
  if (!path.isAbsolute(selectedPath)) {
    throw new Error("Image directory path must be absolute");
  }
  const root = await realpath(selectedPath);
  const rootInfo = await stat(root);
  if (!rootInfo.isDirectory()) {
    throw new Error("Selected image folder must be a directory");
  }

  const id = randomUUID();
  const entriesById = new Map<
    string,
    { kind: ImageDirectoryEntry["kind"]; path: string }
  >();
  const entries: ImageDirectoryEntry[] = [];
  let truncated = false;

  const addEntry = (
    kind: ImageDirectoryEntry["kind"],
    absolutePath: string,
    relativePath: string,
  ) => {
    const entryId = randomUUID();
    entriesById.set(entryId, { kind, path: absolutePath });
    entries.push({
      kind,
      id: entryId,
      name: path.basename(relativePath),
      relativePath: relativeDisplayPath(relativePath),
    });
  };

  const visit = async (directory: string, relativeDirectory: string) => {
    if (entries.length >= MAX_IMAGE_DIRECTORY_ENTRIES) {
      truncated = true;
      return;
    }

    let dirents: Dirent[];
    try {
      dirents = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      console.warn(
        "[image-directory] skipping unreadable directory:",
        directory,
        error,
      );
      return;
    }

    dirents.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, {
        numeric: true,
        sensitivity: "base",
      })
    );

    for (const dirent of dirents) {
      if (entries.length >= MAX_IMAGE_DIRECTORY_ENTRIES) {
        truncated = true;
        return;
      }
      // Do not let a directory browse silently expand outside the user's
      // chosen root. Opening re-validates real paths as well, in case the
      // filesystem changes after this scan.
      if (dirent.isSymbolicLink()) continue;

      const relativePath = relativeDirectory
        ? path.join(relativeDirectory, dirent.name)
        : dirent.name;
      const absolutePath = path.join(directory, dirent.name);

      if (dirent.isDirectory()) {
        if (isSupportedImageDirectoryName(dirent.name)) {
          addEntry("zarr", absolutePath, relativePath);
        } else {
          await visit(absolutePath, relativePath);
        }
      } else if (dirent.isFile() && isSupportedImageFileName(dirent.name)) {
        addEntry("file", absolutePath, relativePath);
      }
    }
  };

  await visit(root, "");
  imageDirectories.set(id, { root, ownerId, entries: entriesById });

  return {
    id,
    name: path.basename(root),
    entries,
    truncated,
  };
}

function releaseImageDirectory(id: string, ownerId: number) {
  const directory = imageDirectories.get(id);
  if (directory?.ownerId === ownerId) imageDirectories.delete(id);
}

async function registerImageDirectoryEntry(
  directoryId: string,
  entryId: string,
  ownerId: number,
): Promise<LocalResourceRegistration> {
  const directory = imageDirectories.get(directoryId);
  if (!directory || directory.ownerId !== ownerId) {
    throw new Error("Image directory is no longer available");
  }
  const entry = directory.entries.get(entryId);
  if (!entry) throw new Error("Image directory entry is no longer available");

  const resolved = await realpath(entry.path);
  if (!isInsideRoot(resolved, directory.root)) {
    throw new Error("Image directory entry escapes the selected folder");
  }
  const info = await stat(resolved);
  if (entry.kind === "file" && !info.isFile()) {
    throw new Error("Image directory entry is no longer a file");
  }
  if (entry.kind === "zarr" && !info.isDirectory()) {
    throw new Error("Image directory entry is no longer a directory");
  }
  return registerLocalResource(resolved, ownerId);
}

// Mirror of what the renderer reports via 'menu:state'. The menu is rebuilt
// from this object every time it changes so checkmarks and enabled/disabled
// stay in sync with the loaded image / segmentation.
// All fields except canClosePane describe the *active* pane (the one the user
// last clicked), so pane-scoped actions like Image ▸ Type apply to it alone.
type RendererMenuState = {
  surface: "legacy" | "minimal";
  hasImage: boolean;
  hasMultipleImages: boolean;
  hasSegmentation: boolean;
  downcastEnabled: boolean;
  canDowncast: boolean;
  isEightBit: boolean;
  annotationTool: AnnotationTool | null;
  freehandMode: boolean;
  hasAnnotations: boolean;
  hasSelectedAnnotation: boolean;
  canCopyAnnotationsToPanes: boolean;
  canUndoAnnotationAction: boolean;
  canCopySelectedAnnotationHistogram: boolean;
  canCopyImageAnnotationHistograms: boolean;
  canCopyAllAnnotationHistograms: boolean;
  selectedAnnotationChannels: {
    channelIndex: number;
    channelName: string;
  }[];
  imageChannels: {
    channelIndex: number;
    channelName: string;
  }[];
  canClosePane: boolean;
  canMirror: boolean;
  canLink: boolean;
  synchronized: boolean;
  activeIsAnchor: boolean;
};
type AnnotationTool =
  | "freehand"
  | "rectangle"
  | "polygon"
  | "ellipse"
  | "smart";
let menuState: RendererMenuState = {
  surface: "legacy",
  hasImage: false,
  hasMultipleImages: false,
  hasSegmentation: false,
  downcastEnabled: false,
  canDowncast: false,
  isEightBit: false,
  annotationTool: null,
  freehandMode: false,
  hasAnnotations: false,
  hasSelectedAnnotation: false,
  canCopyAnnotationsToPanes: false,
  canUndoAnnotationAction: false,
  canCopySelectedAnnotationHistogram: false,
  canCopyImageAnnotationHistograms: false,
  canCopyAllAnnotationHistograms: false,
  selectedAnnotationChannels: [],
  imageChannels: [],
  canClosePane: false,
  canMirror: false,
  canLink: false,
  synchronized: false,
  activeIsAnchor: false,
};

const IMAGE_FILTERS = [{
  name: "Microscopy images",
  extensions: [
    "tif",
    "tiff",
    "ome.tif",
    "ome.tiff",
    "png",
    "jpg",
    "jpeg",
    ...OPENSLIDE_EXTENSIONS,
  ],
}];
const SEGMENTATION_FILTERS = [{
  name: "GeoJSON",
  extensions: ["geojson", "json"],
}];

type SnapshotScale = 1 | 0.5 | 0.25;

function snapshotResolutionItems(): MenuItemConstructorOptions[] {
  const items: { label: string; scale: SnapshotScale }[] = [
    { label: "Original View Size", scale: 1 },
    { label: "Medium (50%)", scale: 0.5 },
    { label: "Small (25%)", scale: 0.25 },
  ];
  return items.map(({ label, scale }) => ({
    label,
    click: () => win?.webContents.send("menu:export-view-options", scale),
  }));
}

async function pickAndSend(channel: string, filters: Electron.FileFilter[]) {
  if (!win) return;
  const target = win.webContents;
  const result = await dialog.showOpenDialog(win, {
    properties: ["openFile"],
    filters,
  });
  if (result.canceled || result.filePaths.length === 0) return;
  const registration = await registerLocalResource(
    result.filePaths[0],
    target.id,
  );
  if (target.isDestroyed()) {
    releaseLocalResource(registration.id, target.id);
    return;
  }
  target.send(channel, registration);
}

async function pickImagesAndSend() {
  if (!win) return;
  const target = win.webContents;
  const result = await dialog.showOpenDialog(win, {
    properties: ["openFile", "multiSelections"],
    filters: IMAGE_FILTERS,
  });
  if (result.canceled || result.filePaths.length === 0) return;

  const registrations: LocalResourceRegistration[] = [];
  try {
    // Register sequentially so a later failure can deterministically release
    // every capability that was already created for this selection.
    for (const filePath of result.filePaths) {
      registrations.push(await registerLocalResource(filePath, target.id));
    }
  } catch (error) {
    for (const registration of registrations) {
      releaseLocalResource(registration.id, target.id);
    }
    throw error;
  }

  if (target.isDestroyed()) {
    for (const registration of registrations) {
      releaseLocalResource(registration.id, target.id);
    }
    return;
  }
  target.send("menu:open-images", registrations);
}

async function requestImageType(type: "uint8" | "uint16") {
  if (!win) return;
  let scope: "active" | "all" = "active";
  if (menuState.hasMultipleImages) {
    const label = type === "uint8" ? "8-bit" : "16-bit";
    const result = await dialog.showMessageBox(win, {
      type: "question",
      buttons: ["All Images", "This Image Only"],
      defaultId: 0,
      cancelId: 1,
      message: `Apply ${label} type casting to all open images?`,
      detail: "Choose whether to update every open image or only the active image.",
    });
    scope = result.response === 0 ? "all" : "active";
  }
  win.webContents.send("menu:set-type", type, scope);
}

async function pickDirectoryAndSend(channel: string) {
  if (!win) return;
  const target = win.webContents;
  const result = await dialog.showOpenDialog(win, {
    properties: ["openDirectory"],
    title: "Open OME-Zarr Dataset",
  });
  if (result.canceled || result.filePaths.length === 0) return;
  const registration = await registerLocalResource(
    result.filePaths[0],
    target.id,
  );
  if (target.isDestroyed()) {
    releaseLocalResource(registration.id, target.id);
    return;
  }
  target.send(channel, registration);
}

function parseByteRange(
  value: string,
  fileSize: number,
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || fileSize <= 0 || (!match[1] && !match[2])) return null;

  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return null;
    return {
      start: Math.max(0, fileSize - suffixLength),
      end: fileSize - 1,
    };
  }

  const start = Number(match[1]);
  if (!Number.isSafeInteger(start) || start < 0 || start >= fileSize) return null;
  const requestedEnd = match[2] ? Number(match[2]) : fileSize - 1;
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) return null;
  return { start, end: Math.min(requestedEnd, fileSize - 1) };
}

async function streamLocalFile(
  request: Request,
  filePath: string,
): Promise<Response> {
  let fileSize: number;
  try {
    fileSize = (await stat(filePath)).size;
  } catch {
    return new Response("Not found", { status: 404 });
  }

  const rangeHeader = request.headers.get("Range");
  const baseHeaders: Record<string, string> = {
    "Accept-Ranges": "bytes",
    "Content-Type": "application/octet-stream",
  };
  if (rangeHeader) {
    const range = parseByteRange(rangeHeader, fileSize);
    if (!range) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${fileSize}` },
      });
    }
    const { start, end } = range;
    const stream = createReadStream(filePath, { start, end });
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 206,
      headers: {
        ...baseHeaders,
        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
        "Content-Length": String(end - start + 1),
      },
    });
  }

  const stream = createReadStream(filePath);
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    status: 200,
    headers: { ...baseHeaders, "Content-Length": String(fileSize) },
  });
}

function buildMenu() {
  const isMac = process.platform === "darwin";
  if (menuState.surface === "minimal") {
    const template: MenuItemConstructorOptions[] = [];
    if (isMac) {
      template.push({
        label: app.name,
        submenu: [
          { role: "about" },
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      });
    }
    template.push({
      label: "File",
      submenu: [
        {
          label: "Open Image…",
          accelerator: "CmdOrCtrl+O",
          click: () => pickImagesAndSend(),
        },
        {
          label: "Open OME-Zarr Dataset…",
          click: () => pickDirectoryAndSend("menu:open-image"),
        },
        { type: "separator" },
        {
          label: "Close Image",
          accelerator: "CmdOrCtrl+W",
          enabled: menuState.hasImage,
          click: () => win?.webContents.send("menu:close-image"),
        },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    });
    template.push({
      label: "Pane",
      submenu: [
        {
          label: "Split Right",
          accelerator: "CmdOrCtrl+\\",
          click: () => win?.webContents.send("menu:split-right"),
        },
        {
          label: "Split Below",
          accelerator: "CmdOrCtrl+Shift+\\",
          click: () => win?.webContents.send("menu:split-below"),
        },
        {
          label: "Mirror to New Pane",
          accelerator: "CmdOrCtrl+Shift+M",
          enabled: menuState.canMirror,
          click: () => win?.webContents.send("menu:mirror"),
        },
        { type: "separator" },
        {
          label: menuState.activeIsAnchor
            ? "Active Pane Is View Anchor"
            : "Set Active Pane as View Anchor",
          enabled: menuState.hasImage && !menuState.activeIsAnchor,
          click: () => win?.webContents.send("menu:set-sync-anchor"),
        },
        {
          label: "Match View to Anchor",
          enabled: menuState.canLink,
          click: () => win?.webContents.send("menu:match-to-anchor"),
        },
        {
          label: "Synchronize Movement",
          type: "checkbox",
          checked: menuState.synchronized,
          enabled: menuState.canLink,
          click: () => win?.webContents.send("menu:toggle-sync"),
        },
        { type: "separator" },
        {
          label: "Close Pane",
          accelerator: "CmdOrCtrl+Shift+W",
          enabled: menuState.canClosePane,
          click: () => win?.webContents.send("menu:close-pane"),
        },
      ],
    });
    template.push({ role: "windowMenu" });
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    return;
  }
  const template: MenuItemConstructorOptions[] = [];
  const selectedAnnotationChannelItems: MenuItemConstructorOptions[] =
    menuState.selectedAnnotationChannels.length > 0
      ? menuState.selectedAnnotationChannels.map((channel) => ({
          label: channel.channelName,
          click: () =>
            win?.webContents.send(
              "menu:open-selected-annotation-channel-histogram",
              channel.channelIndex,
            ),
        }))
      : [{ label: "No quantified channels", enabled: false }];

  // One item per image channel for Image ▸ Expand Histogram — opens that
  // channel's histogram modal, the menu equivalent of the per-channel
  // "Expand" button in the controls panel.
  const imageChannelItems: MenuItemConstructorOptions[] =
    menuState.imageChannels.length > 0
      ? menuState.imageChannels.map((channel) => ({
        label: channel.channelName,
        click: () =>
          win?.webContents.send(
            "menu:open-channel-histogram",
            channel.channelIndex,
          ),
      }))
      : [{ label: "No channels", enabled: false }];

  if (isMac) {
    template.push({
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  }

  template.push({
    label: "File",
    submenu: [
      {
        label: "Open Image…",
        accelerator: "CmdOrCtrl+O",
        click: () => pickAndSend("menu:open-image", IMAGE_FILTERS),
      },
      {
        label: "Open Image Folder…",
        click: () => win?.webContents.send("menu:open-image-folder"),
      },
      {
        label: "Open OME-Zarr Dataset…",
        click: () => pickDirectoryAndSend("menu:open-image"),
      },
      {
        label: "Open Segmentation…",
        accelerator: "CmdOrCtrl+Shift+O",
        enabled: menuState.hasImage,
        click: () =>
          pickAndSend("menu:open-segmentation", SEGMENTATION_FILTERS),
      },
      {
        label: "Import Annotations from GeoJSON…",
        enabled: menuState.hasImage,
        click: () =>
          pickAndSend("menu:open-segmentation", SEGMENTATION_FILTERS),
      },
      {
        label: "Export Annotations as GeoJSON…",
        accelerator: "CmdOrCtrl+E",
        enabled: menuState.hasAnnotations,
        click: () => win?.webContents.send("menu:export-annotations"),
      },
      {
        label: "Export View as PNG",
        enabled: menuState.hasImage,
        submenu: snapshotResolutionItems(),
      },
      { type: "separator" },
      {
        label: "Close Segmentation",
        enabled: menuState.hasSegmentation,
        click: () => win?.webContents.send("menu:close-segmentation"),
      },
      {
        label: "Close Image",
        accelerator: "CmdOrCtrl+W",
        enabled: menuState.hasImage,
        click: () => win?.webContents.send("menu:close-image"),
      },
      { type: "separator" },
      isMac ? { role: "close" } : { role: "quit" },
    ],
  });

  template.push({
    label: "Image",
    submenu: [
      {
        label: "Type",
        submenu: [
          {
            label: "8-bit",
            type: "radio",
            checked: menuState.hasImage && menuState.isEightBit,
            enabled: menuState.hasImage &&
              (menuState.canDowncast || menuState.isEightBit),
            click: () => void requestImageType("uint8"),
          },
          {
            label: "16-bit",
            type: "radio",
            checked: menuState.hasImage && !menuState.isEightBit,
            enabled: menuState.hasImage && menuState.canDowncast,
            click: () => void requestImageType("uint16"),
          },
        ],
      },
      { type: 'separator' },
      {
        label: 'Morphology…',
        enabled: menuState.hasImage,
        click: () => win?.webContents.send('menu:morphology'),
      },
      {
        label: 'Thresholding…',
        enabled: menuState.hasImage,
        click: () => win?.webContents.send('menu:thresholding'),
      },
      { type: 'separator' },
      {
        label: 'Rotate Left 90°',
        enabled: menuState.hasImage,
        click: () => win?.webContents.send('menu:rotate', -90),
      },
      {
        label: 'Rotate Right 90°',
        enabled: menuState.hasImage,
        click: () => win?.webContents.send('menu:rotate', 90),
      },
      { type: 'separator' },
      {
        label: 'Expand Histogram',
        enabled: menuState.hasImage && menuState.imageChannels.length > 0,
        submenu: imageChannelItems,
      },
    ],
  });

  template.push({
    label: "Annotations",
    submenu: [
      {
        label: "Freehand Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+F",
        checked: menuState.annotationTool === "freehand",
        enabled: menuState.hasImage,
        click: () =>
          win?.webContents.send("menu:set-annotation-tool", "freehand"),
      },
      {
        label: "Rectangle Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+R",
        checked: menuState.annotationTool === "rectangle",
        enabled: menuState.hasImage,
        click: () =>
          win?.webContents.send("menu:set-annotation-tool", "rectangle"),
      },
      {
        label: "Polygon Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+P",
        checked: menuState.annotationTool === "polygon",
        enabled: menuState.hasImage,
        click: () =>
          win?.webContents.send("menu:set-annotation-tool", "polygon"),
      },
      {
        label: "Ellipse Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+E",
        checked: menuState.annotationTool === "ellipse",
        enabled: menuState.hasImage,
        click: () =>
          win?.webContents.send("menu:set-annotation-tool", "ellipse"),
      },
      {
        label: "Click Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+S",
        checked: menuState.annotationTool === "smart",
        enabled: menuState.hasImage,
        click: () =>
          win?.webContents.send("menu:set-annotation-tool", "smart"),
      },
      {
        label: "Pan / Select Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+H",
        checked: menuState.annotationTool === null,
        enabled: menuState.hasImage,
        click: () => win?.webContents.send("menu:set-annotation-tool", null),
      },
      { type: "separator" },
      {
        label: "Undo Annotation Change",
        accelerator: "CmdOrCtrl+Alt+Z",
        enabled: menuState.canUndoAnnotationAction,
        click: () => win?.webContents.send("menu:undo-annotation-action"),
      },
      {
        label: "Delete Selected Annotation",
        accelerator: "Shift+Delete",
        enabled: menuState.hasSelectedAnnotation,
        click: () => win?.webContents.send("menu:delete-selected-annotation"),
      },
      {
        label: "Clear Annotation Selection",
        enabled: menuState.hasSelectedAnnotation,
        click: () => win?.webContents.send("menu:clear-annotation-selection"),
      },
      { type: "separator" },
      {
        label: "Copy Selected Annotation Histogram",
        accelerator: "CmdOrCtrl+C",
        enabled: menuState.canCopySelectedAnnotationHistogram,
        click: () => win?.webContents.send("menu:copy-selected-annotation-histogram"),
      },
      {
        label: "Copy Image Annotation Histograms",
        accelerator: "CmdOrCtrl+C",
        enabled: menuState.canCopyImageAnnotationHistograms,
        click: () =>
          win?.webContents.send("menu:copy-image-annotation-histograms"),
      },
      {
        label: "Copy All Image Annotation Histograms",
        enabled: menuState.canCopyAllAnnotationHistograms,
        click: () =>
          win?.webContents.send("menu:copy-all-annotation-histograms"),
      },
      {
        label: "Open Selected Annotation Histogram",
        enabled: menuState.selectedAnnotationChannels.length > 0,
        submenu: selectedAnnotationChannelItems,
      },
      {
        label: "Copy Annotations to Other Panes",
        accelerator: "CmdOrCtrl+Alt+C",
        enabled: menuState.hasAnnotations && menuState.canCopyAnnotationsToPanes,
        click: () => win?.webContents.send("menu:copy-annotations-to-panes"),
      },
    ],
  });

  template.push({
    label: "Pane",
    submenu: [
      {
        label: "Split Right",
        accelerator: "CmdOrCtrl+\\",
        click: () => win?.webContents.send("menu:split-right"),
      },
      {
        label: "Split Below",
        accelerator: "CmdOrCtrl+Shift+\\",
        click: () => win?.webContents.send("menu:split-below"),
      },
      {
        label: "Mirror to New Pane",
        accelerator: "CmdOrCtrl+Shift+M",
        enabled: menuState.canMirror,
        click: () => win?.webContents.send("menu:mirror"),
      },
      { type: "separator" },
      {
        label: "Match to First",
        enabled: menuState.canLink,
        click: () => win?.webContents.send("menu:match-to-first"),
      },
      {
        label: "Synchronize Movement",
        type: "checkbox",
        checked: menuState.synchronized,
        enabled: menuState.canLink,
        click: () => win?.webContents.send("menu:toggle-sync"),
      },
      { type: "separator" },
      {
        label: "Close Pane",
        accelerator: "CmdOrCtrl+Shift+W",
        enabled: menuState.canClosePane,
        click: () => win?.webContents.send("menu:close-pane"),
      },
    ],
  });

  template.push({
    label: "View",
    submenu: [
      { role: "reload" },
      { role: "toggleDevTools" },
      { type: "separator" },
      { role: "togglefullscreen" },
    ],
  });

  template.push({ role: "windowMenu" });

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    icon: path.join(process.env.VITE_PUBLIC, "electron-vite.svg"),
    webPreferences: {
      preload: path.join(__dirname, "preload.mjs"),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  win.webContents.on("will-navigate", (event) => {
    event.preventDefault();
  });

  win.webContents.on("console-message", (details) => {
    console.log(
      `[renderer:${details.level}] ${details.message}  ` +
        `(${details.sourceId}:${details.lineNumber})`,
    );
  });
  const rendererId = win.webContents.id;
  win.webContents.on("render-process-gone", (_e, details) => {
    releaseLocalResourcesForOwner(rendererId);
    console.log("[renderer crashed]", details);
  });
  win.on("closed", () => {
    releaseLocalResourcesForOwner(rendererId);
  });

  win.webContents.once("did-finish-load", () => {
    // Let the renderer open immediately; model imports/loading run in the
    // persistent sidecar without awaiting them on the window startup path.
    void prepareSmartSegmentation();
  });

  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL);
    // Docked — detached devtools on macOS frequently swallow keyboard focus.
    win.webContents.openDevTools();
  } else {
    win.loadFile(path.join(RENDERER_DIST, "index.html"));
  }
}

// Renderer pushes its current image/segmentation/type state here whenever it
// changes; we rebuild the menu so accelerators, checkmarks, and enabled
// states reflect the truth without per-item polling.
ipcMain.on("menu:state", (_event, state: Partial<RendererMenuState>) => {
  if (state.surface && state.surface !== menuState.surface) {
    menuState = {
      surface: state.surface,
      hasImage: false,
      hasMultipleImages: false,
      hasSegmentation: false,
      downcastEnabled: false,
      canDowncast: false,
      isEightBit: false,
      annotationTool: null,
      freehandMode: false,
      hasAnnotations: false,
      hasSelectedAnnotation: false,
      canCopyAnnotationsToPanes: false,
      canUndoAnnotationAction: false,
      canCopySelectedAnnotationHistogram: false,
      canCopyImageAnnotationHistograms: false,
      canCopyAllAnnotationHistograms: false,
      selectedAnnotationChannels: [],
      imageChannels: [],
      canClosePane: false,
      canMirror: false,
      canLink: false,
      synchronized: false,
      activeIsAnchor: false,
      ...state,
    };
  } else {
    menuState = { ...menuState, ...state };
  }
  buildMenu();
});

ipcMain.handle("snapshot:save", async (_event, payload: unknown) => {
  if (!win || typeof payload !== "object" || payload === null) return null;
  const candidate = payload as {
    bytes?: unknown;
    defaultPath?: unknown;
  };
  if (
    typeof candidate.defaultPath !== "string" ||
    !(candidate.bytes instanceof Uint8Array)
  ) {
    throw new Error("Invalid snapshot export request");
  }

  const result = await dialog.showSaveDialog(win, {
    defaultPath: candidate.defaultPath,
    filters: [{
      name: "PNG Image",
      extensions: ["png"],
    }],
  });
  if (result.canceled || !result.filePath) return null;
  await writeFile(result.filePath, candidate.bytes);
  return result.filePath;
});

ipcMain.handle("annotations:save", async (_event, payload: unknown) => {
  if (!win || typeof payload !== "object" || payload === null) return null;
  const candidate = payload as {
    json?: unknown;
    defaultPath?: unknown;
  };
  if (
    typeof candidate.json !== "string" ||
    typeof candidate.defaultPath !== "string"
  ) {
    throw new Error("Invalid annotation export request");
  }

  const result = await dialog.showSaveDialog(win, {
    defaultPath: candidate.defaultPath,
    filters: [{
      name: "GeoJSON",
      extensions: ["geojson", "json"],
    }],
  });
  if (result.canceled || !result.filePath) return null;
  await writeFile(result.filePath, candidate.json, "utf8");
  return result.filePath;
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
    win = null;
  }
});

app.on("before-quit", () => {
  disposeAnnotationExports();
  disposeSmartSegmentation();
  disposeOpenSlide();
  localResources.clear();
  imageDirectories.clear();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

app.whenReady().then(() => {
  registerAnnotationExportIpc();
  registerSmartSegmentationIpc();
  registerOpenSlideIpc((id, ownerId) => {
    const resource = localResourceForOwner(id, ownerId);
    if (!resource || resource.kind !== "file") {
      throw new Error("OpenSlide file registration is invalid or expired");
    }
    return resource.path;
  });
  ipcMain.removeHandler("local-resource:register-dropped");
  ipcMain.removeHandler("local-resource:register-ome-companion");
  ipcMain.removeHandler("local-resource:release");
  ipcMain.removeHandler("image-directory:pick");
  ipcMain.removeHandler("image-directory:open-entry");
  ipcMain.removeHandler("image-directory:close");
  ipcMain.handle(
    "local-resource:register-dropped",
    (event, selectedPath: unknown) => {
      if (
        typeof selectedPath !== "string" ||
        !win ||
        event.sender !== win.webContents
      ) {
        throw new Error("Invalid local resource registration");
      }
      return registerLocalResource(selectedPath, event.sender.id);
    },
  );
  ipcMain.handle(
    "local-resource:register-ome-companion",
    (event, parentId: unknown) => {
      if (
        typeof parentId !== "string" ||
        !win ||
        event.sender !== win.webContents
      ) {
        throw new Error("Invalid OME companion registration");
      }
      return registerOmeCompanionSet(parentId, event.sender.id);
    },
  );
  ipcMain.handle("local-resource:release", (event, id: unknown) => {
    if (typeof id === "string") releaseLocalResource(id, event.sender.id);
  });
  ipcMain.handle("image-directory:pick", async (event) => {
    if (!win || event.sender !== win.webContents) {
      throw new Error("Invalid image directory request");
    }
    const result = await dialog.showOpenDialog(win, {
      properties: ["openDirectory"],
      title: "Open Image Folder",
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return scanImageDirectory(result.filePaths[0], event.sender.id);
  });
  ipcMain.handle(
    "image-directory:open-entry",
    (
      event,
      directoryId: unknown,
      entryId: unknown,
    ) => {
      if (
        typeof directoryId !== "string" ||
        typeof entryId !== "string" ||
        !win ||
        event.sender !== win.webContents
      ) {
        throw new Error("Invalid image directory entry request");
      }
      return registerImageDirectoryEntry(
        directoryId,
        entryId,
        event.sender.id,
      );
    },
  );
  ipcMain.handle("image-directory:close", (event, directoryId: unknown) => {
    if (typeof directoryId === "string") {
      releaseImageDirectory(directoryId, event.sender.id);
    }
  });
  ipcMain.removeAllListeners("image:pick-zarr");
  ipcMain.on("image:pick-zarr", () => {
    void pickDirectoryAndSend("menu:open-image");
  });
  protocol.handle("viv-zarr", async (request) => {
    try {
      const url = new URL(request.url);
      const resource = localResources.get(url.host);
      if (!resource || resource.kind !== "zarr") {
        return new Response("OME-Zarr dataset is no longer open", { status: 404 });
      }
      const root = resource.path;
      const relativePath = decodeURIComponent(url.pathname.slice(1));
      const candidate = path.resolve(root, relativePath);
      if (candidate !== root && !candidate.startsWith(root + path.sep)) {
        return new Response("Invalid OME-Zarr path", { status: 403 });
      }
      const resolved = await realpath(candidate);
      if (resolved !== root && !resolved.startsWith(root + path.sep)) {
        return new Response("OME-Zarr symlink escapes the selected dataset", { status: 403 });
      }
      const info = await stat(resolved);
      if (!info.isFile()) return new Response("Not found", { status: 404 });
      return new Response(
        Readable.toWeb(createReadStream(resolved)) as ReadableStream,
        {
          status: 200,
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(info.size),
          },
        },
      );
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
  protocol.handle("viv-openslide", handleOpenSlideProtocol);
  protocol.handle("viv-ome-companion", async (request) => {
    const url = new URL(request.url);
    const resource = localResources.get(url.host);
    if (!resource || resource.kind !== "ome-companion") {
      return new Response("OME companion registration is invalid or expired", {
        status: 404,
      });
    }
    const fileName = decodeURIComponent(url.pathname.slice(1));
    if (fileName === "metadata.companion.ome") {
      return new Response(resource.metadata, {
        status: 200,
        headers: { "Content-Type": "application/xml; charset=utf-8" },
      });
    }
    const filePath = resource.files.get(fileName);
    return filePath
      ? streamLocalFile(request, filePath)
      : new Response("OME companion file is not registered", {
          status: 404,
        });
  });
  protocol.handle("viv-file", async (request) => {
    // Stream the file straight off disk, honoring Range requests so
    // GeoTIFF.js / loadOmeTiff lazily pull only the bytes they need (IFDs +
    // visible tiles) instead of forcing a full read. This is what makes
    // menu-opened files as fast as drag-dropped ones. We do it with fs
    // directly rather than net.fetch('file://') because the latter returns
    // ERR_FILE_NOT_FOUND for these URLs.
    // The URL host is an unguessable capability registered only after a
    // native file pick or a real disk-backed File crosses the preload bridge.
    // Renderer-controlled path strings are never resolved here.
    const resource = localResources.get(new URL(request.url).host);
    if (!resource || resource.kind !== "file") {
      return new Response("File registration is invalid or expired", {
        status: 404,
      });
    }
    return streamLocalFile(request, resource.path);
  });
  buildMenu();
  createWindow();
});
