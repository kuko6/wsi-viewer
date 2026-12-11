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
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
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
}

// Mirror of what the renderer reports via 'menu:state' (see
// src/app/nativeMenu.ts). The menu is rebuilt from this object every time
// it changes so checkmarks and enabled/disabled states stay in sync. Fields
// describe the *active* pane, except canClosePane.
// The renderer's MenuState (src/app/nativeMenu.ts): the focused pane's
// commands, as its own pane menus see them, plus its split's tab commands.
type RendererMenuState = {
  hasImage: boolean;
  loading: boolean;
  isAnchor: boolean;
  canLink: boolean;
  synchronized: boolean;
  canClosePane: boolean;
  // There are other splits to cover / the active split covers them.
  canMaximize: boolean;
  maximized: boolean;
  // The active pane can move into a window of its own / is in one.
  canFloat: boolean;
  floating: boolean;
  // The active tab can close: it has an image, or it is one of several tabs.
  canCloseTab: boolean;
  // The active split has more than one tab.
  canSwitchTabs: boolean;
};
let menuState: RendererMenuState = {
  hasImage: false,
  loading: false,
  isAnchor: false,
  canLink: false,
  synchronized: false,
  canClosePane: false,
  canMaximize: false,
  maximized: false,
  canFloat: false,
  floating: false,
  canCloseTab: false,
  canSwitchTabs: false,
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
        enabled: menuState.canCloseTab,
        click: () => win?.webContents.send("menu:close-image"),
      },
      { type: "separator" },
      isMac ? { role: "close" } : { role: "quit" },
    ],
  });
  // macOS routes Cmd+A/C/V/X/Z in text fields through the Edit menu's items:
  // without it, select all, copy and paste do nothing in the search fields
  // and inputs. The renderer sees each key first, so the annotation undo and
  // redo shortcuts (which call preventDefault outside text fields) still win
  // on the slide.
  template.push({ role: "editMenu" });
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
        enabled: menuState.hasImage,
        click: () => win?.webContents.send("menu:mirror"),
      },
      {
        // The renderer's tab bar quotes this accelerator
        // (MAXIMIZE_PANE_ACCELERATOR in src/app/lib/platform.ts).
        label: "Maximize Pane",
        type: "checkbox",
        checked: menuState.maximized,
        accelerator: "CmdOrCtrl+Shift+Enter",
        enabled: menuState.maximized || menuState.canMaximize,
        click: () => win?.webContents.send("menu:toggle-maximize"),
      },
      {
        label: "Float in New Window",
        type: "checkbox",
        checked: menuState.floating,
        enabled: menuState.floating || menuState.canFloat,
        click: () => win?.webContents.send("menu:toggle-float"),
      },
      { type: "separator" },
      {
        // Cmd+Shift+] / [ as in Safari and Terminal. With a modifier, so
        // the brackets still type in text fields: a menu accelerator takes
        // its key before the page sees it.
        label: "Show Next Tab",
        accelerator: "CmdOrCtrl+Shift+]",
        enabled: menuState.canSwitchTabs,
        click: () => win?.webContents.send("menu:next-tab"),
      },
      {
        label: "Show Previous Tab",
        accelerator: "CmdOrCtrl+Shift+[",
        enabled: menuState.canSwitchTabs,
        click: () => win?.webContents.send("menu:previous-tab"),
      },
      { type: "separator" },
      {
        label: menuState.isAnchor
          ? "Active Pane Is View Anchor"
          : "Set Active Pane as View Anchor",
        enabled: menuState.hasImage && !menuState.isAnchor,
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
}

// Must match src/app/lib/floatingWindow.ts.
const FLOATING_WINDOW_NAME_PREFIX = "wsi-floating-pane-";

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    icon: path.join(process.env.VITE_PUBLIC, "electron-vite.svg"),
    // macOS: the renderer draws its own 35px title bar (src/app TitleBar,
    // --titlebar-height) with the traffic lights inset into it, centered
    // vertically. Windows and Linux keep the native frame; the renderer's bar
    // then only carries the layout actions.
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset" as const,
          // Centers the lights in the 35px bar. Tuned on macOS 26, whose
          // larger lights sit about 9px below this y.
          trafficLightPosition: { x: 12, y: 9 },
        }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.mjs"),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      // Floating panes render in child windows but run on this window's
      // JavaScript, timers and animation frames. Throttled frames here would
      // freeze every floating window while the main one is minimized or
      // hidden behind them.
      backgroundThrottling: false,
    },
  });

  // The renderer opens exactly one kind of window: an about:blank child for
  // a floating pane (src/app/lib/floatingWindow.ts), which it fills and
  // scripts itself. Nothing else may open a window.
  const parent = win;
  parent.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url !== "about:blank" || !frameName.startsWith(FLOATING_WINDOW_NAME_PREFIX)) {
      return { action: "deny" };
    }
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        minWidth: 320,
        minHeight: 240,
        autoHideMenuBar: true,
        // The same inset title bar as the main window (createWindow); the
        // renderer draws the bar itself.
        ...(process.platform === "darwin"
          ? {
              titleBarStyle: "hiddenInset" as const,
              trafficLightPosition: { x: 12, y: 9 },
            }
          : {}),
      },
    };
  });
  parent.webContents.on("did-create-window", (child) => {
    child.webContents.on("will-navigate", (event) => event.preventDefault());
    // A floating pane runs in the main window's renderer; without it the
    // child would show a pane nobody drives any more.
    const closeChild = () => {
      if (!child.isDestroyed()) child.close();
    };
    parent.once("closed", closeChild);
    child.once("closed", () => parent.off("closed", closeChild));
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
  menuState = { ...menuState, ...state };
  buildMenu();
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
