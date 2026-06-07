import { protocol, ipcMain, app, BrowserWindow, Menu, dialog } from "electron";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
protocol.registerSchemesAsPrivileged([
  {
    scheme: "viv-file",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      stream: true,
      corsEnabled: true
    }
  }
]);
const __dirname$1 = path.dirname(fileURLToPath(import.meta.url));
process.env.APP_ROOT = path.join(__dirname$1, "..");
const VITE_DEV_SERVER_URL = process.env["VITE_DEV_SERVER_URL"];
const MAIN_DIST = path.join(process.env.APP_ROOT, "dist-electron");
const RENDERER_DIST = path.join(process.env.APP_ROOT, "dist");
process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL ? path.join(process.env.APP_ROOT, "public") : RENDERER_DIST;
let win;
let menuState = {
  hasImage: false,
  hasSegmentation: false,
  downcastEnabled: false,
  canDowncast: false,
  annotationTool: null,
  freehandMode: false,
  hasRois: false,
  hasSelectedRoi: false,
  canCopyRoisToPanes: false,
  canUndoRoiAction: false,
  canCopySelectedRoiHistogram: false,
  selectedRoiChannels: [],
  imageChannels: [],
  canClosePane: false,
  canMirror: false,
  canLink: false,
  synchronized: false
};
const IMAGE_FILTERS = [{
  name: "TIFF / OME-TIFF",
  extensions: ["tif", "tiff", "ome.tif", "ome.tiff"]
}];
const SEGMENTATION_FILTERS = [{
  name: "GeoJSON",
  extensions: ["geojson", "json"]
}];
async function pickAndSend(channel, filters) {
  if (!win) return;
  const result = await dialog.showOpenDialog(win, {
    properties: ["openFile"],
    filters
  });
  if (result.canceled || result.filePaths.length === 0) return;
  win.webContents.send(channel, result.filePaths[0]);
}
function buildMenu() {
  const isMac = process.platform === "darwin";
  const template = [];
  const selectedRoiChannelItems = menuState.selectedRoiChannels.length > 0 ? menuState.selectedRoiChannels.flatMap((channel) => [
    {
      label: `Copy ${channel.channelName}`,
      click: () => win == null ? void 0 : win.webContents.send(
        "menu:copy-selected-roi-channel-histogram",
        channel.channelIndex
      )
    },
    {
      label: `Open ${channel.channelName} Histogram`,
      click: () => win == null ? void 0 : win.webContents.send(
        "menu:open-selected-roi-channel-histogram",
        channel.channelIndex
      )
    }
  ]) : [{ label: "No quantified channels", enabled: false }];
  const imageChannelItems = menuState.imageChannels.length > 0 ? menuState.imageChannels.map((channel) => ({
    label: channel.channelName,
    click: () => win == null ? void 0 : win.webContents.send(
      "menu:open-channel-histogram",
      channel.channelIndex
    )
  })) : [{ label: "No channels", enabled: false }];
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
        { role: "quit" }
      ]
    });
  }
  template.push({
    label: "File",
    submenu: [
      {
        label: "Open Image…",
        accelerator: "CmdOrCtrl+O",
        click: () => pickAndSend("menu:open-image", IMAGE_FILTERS)
      },
      {
        label: "Open Segmentation…",
        accelerator: "CmdOrCtrl+Shift+O",
        enabled: menuState.hasImage,
        click: () => pickAndSend("menu:open-segmentation", SEGMENTATION_FILTERS)
      },
      {
        label: "Import Annotations from GeoJSON…",
        enabled: menuState.hasImage,
        click: () => pickAndSend("menu:open-segmentation", SEGMENTATION_FILTERS)
      },
      {
        label: "Export Annotations as GeoJSON…",
        accelerator: "CmdOrCtrl+E",
        enabled: menuState.hasRois,
        click: () => win == null ? void 0 : win.webContents.send("menu:export-annotations")
      },
      { type: "separator" },
      {
        label: "Close Segmentation",
        enabled: menuState.hasSegmentation,
        click: () => win == null ? void 0 : win.webContents.send("menu:close-segmentation")
      },
      {
        label: "Close Image",
        accelerator: "CmdOrCtrl+W",
        enabled: menuState.hasImage,
        click: () => win == null ? void 0 : win.webContents.send("menu:close-image")
      },
      { type: "separator" },
      isMac ? { role: "close" } : { role: "quit" }
    ]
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
            checked: menuState.downcastEnabled,
            enabled: menuState.hasImage && (menuState.canDowncast || menuState.downcastEnabled),
            click: () => win == null ? void 0 : win.webContents.send("menu:set-type", "uint8")
          },
          {
            label: "16-bit",
            type: "radio",
            checked: !menuState.downcastEnabled,
            enabled: menuState.hasImage,
            click: () => win == null ? void 0 : win.webContents.send("menu:set-type", "uint16")
          }
        ]
      },
      { type: "separator" },
      {
        label: "Morphology…",
        enabled: menuState.hasImage,
        click: () => win == null ? void 0 : win.webContents.send("menu:morphology")
      },
      {
        label: "Thresholding…",
        enabled: menuState.hasImage,
        click: () => win == null ? void 0 : win.webContents.send("menu:thresholding")
      },
      { type: "separator" },
      {
        label: "Expand Histogram",
        enabled: menuState.hasImage && menuState.imageChannels.length > 0,
        submenu: imageChannelItems
      }
    ]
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
        click: () => win == null ? void 0 : win.webContents.send("menu:set-annotation-tool", "freehand")
      },
      {
        label: "Rectangle Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+R",
        checked: menuState.annotationTool === "rectangle",
        enabled: menuState.hasImage,
        click: () => win == null ? void 0 : win.webContents.send("menu:set-annotation-tool", "rectangle")
      },
      {
        label: "Polygon Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+P",
        checked: menuState.annotationTool === "polygon",
        enabled: menuState.hasImage,
        click: () => win == null ? void 0 : win.webContents.send("menu:set-annotation-tool", "polygon")
      },
      {
        label: "Ellipse Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+E",
        checked: menuState.annotationTool === "ellipse",
        enabled: menuState.hasImage,
        click: () => win == null ? void 0 : win.webContents.send("menu:set-annotation-tool", "ellipse")
      },
      {
        label: "Pan / Select Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+H",
        checked: menuState.annotationTool === null,
        enabled: menuState.hasImage,
        click: () => win == null ? void 0 : win.webContents.send("menu:set-annotation-tool", null)
      },
      { type: "separator" },
      {
        label: "Undo Annotation Change",
        accelerator: "CmdOrCtrl+Alt+Z",
        enabled: menuState.canUndoRoiAction,
        click: () => win == null ? void 0 : win.webContents.send("menu:undo-roi-action")
      },
      {
        label: "Delete Selected Annotation",
        accelerator: "Shift+Delete",
        enabled: menuState.hasSelectedRoi,
        click: () => win == null ? void 0 : win.webContents.send("menu:delete-selected-roi")
      },
      {
        label: "Clear Annotation Selection",
        enabled: menuState.hasSelectedRoi,
        click: () => win == null ? void 0 : win.webContents.send("menu:clear-roi-selection")
      },
      { type: "separator" },
      {
        label: "Copy Selected Annotation Histogram",
        accelerator: "CmdOrCtrl+C",
        enabled: menuState.canCopySelectedRoiHistogram,
        click: () => win == null ? void 0 : win.webContents.send("menu:copy-selected-roi-histogram")
      },
      {
        label: "Selected Annotation Channel Histograms",
        enabled: menuState.selectedRoiChannels.length > 0,
        submenu: selectedRoiChannelItems
      },
      {
        label: "Copy Annotations to Other Panes",
        accelerator: "CmdOrCtrl+Alt+C",
        enabled: menuState.hasRois && menuState.canCopyRoisToPanes,
        click: () => win == null ? void 0 : win.webContents.send("menu:copy-rois-to-panes")
      }
    ]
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
        click: () => win == null ? void 0 : win.webContents.send("menu:set-annotation-tool", "freehand")
      },
      {
        label: "Rectangle Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+R",
        checked: menuState.annotationTool === "rectangle",
        enabled: menuState.hasImage,
        click: () => win == null ? void 0 : win.webContents.send("menu:set-annotation-tool", "rectangle")
      },
      {
        label: "Polygon Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+P",
        checked: menuState.annotationTool === "polygon",
        enabled: menuState.hasImage,
        click: () => win == null ? void 0 : win.webContents.send("menu:set-annotation-tool", "polygon")
      },
      {
        label: "Ellipse Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+E",
        checked: menuState.annotationTool === "ellipse",
        enabled: menuState.hasImage,
        click: () => win == null ? void 0 : win.webContents.send("menu:set-annotation-tool", "ellipse")
      },
      {
        label: "Pan / Select Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+H",
        checked: menuState.annotationTool === null,
        enabled: menuState.hasImage,
        click: () => win == null ? void 0 : win.webContents.send("menu:set-annotation-tool", null)
      },
      { type: "separator" },
      {
        label: "Undo Annotation Change",
        accelerator: "CmdOrCtrl+Alt+Z",
        enabled: menuState.canUndoRoiAction,
        click: () => win == null ? void 0 : win.webContents.send("menu:undo-roi-action")
      },
      {
        label: "Delete Selected Annotation",
        accelerator: "Shift+Delete",
        enabled: menuState.hasSelectedRoi,
        click: () => win == null ? void 0 : win.webContents.send("menu:delete-selected-roi")
      },
      {
        label: "Clear Annotation Selection",
        enabled: menuState.hasSelectedRoi,
        click: () => win == null ? void 0 : win.webContents.send("menu:clear-roi-selection")
      },
      { type: "separator" },
      {
        label: "Copy Selected Annotation Histogram",
        accelerator: "CmdOrCtrl+C",
        enabled: menuState.canCopySelectedRoiHistogram,
        click: () => win == null ? void 0 : win.webContents.send("menu:copy-selected-roi-histogram")
      },
      {
        label: "Selected Annotation Channel Histograms",
        enabled: menuState.selectedRoiChannels.length > 0,
        submenu: selectedRoiChannelItems
      },
      {
        label: "Copy Annotations to Other Panes",
        accelerator: "CmdOrCtrl+Alt+C",
        enabled: menuState.hasRois && menuState.canCopyRoisToPanes,
        click: () => win == null ? void 0 : win.webContents.send("menu:copy-rois-to-panes")
      }
    ]
  });
  template.push({
    label: "Pane",
    submenu: [
      {
        label: "Split Right",
        accelerator: "CmdOrCtrl+\\",
        click: () => win == null ? void 0 : win.webContents.send("menu:split")
      },
      {
        label: "Mirror to New Pane",
        accelerator: "CmdOrCtrl+Shift+M",
        enabled: menuState.canMirror,
        click: () => win == null ? void 0 : win.webContents.send("menu:mirror")
      },
      { type: "separator" },
      {
        label: "Match to First",
        enabled: menuState.canLink,
        click: () => win == null ? void 0 : win.webContents.send("menu:match-to-first")
      },
      {
        label: "Synchronize Movement",
        type: "checkbox",
        checked: menuState.synchronized,
        enabled: menuState.canLink,
        click: () => win == null ? void 0 : win.webContents.send("menu:toggle-sync")
      },
      { type: "separator" },
      {
        label: "Close Pane",
        accelerator: "CmdOrCtrl+Shift+W",
        enabled: menuState.canClosePane,
        click: () => win == null ? void 0 : win.webContents.send("menu:close-pane")
      }
    ]
  });
  template.push({
    label: "View",
    submenu: [
      { role: "reload" },
      { role: "toggleDevTools" },
      { type: "separator" },
      { role: "togglefullscreen" }
    ]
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
      preload: path.join(__dirname$1, "preload.mjs"),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  });
  win.webContents.on("will-navigate", (event) => {
    event.preventDefault();
  });
  win.webContents.on("console-message", (_e, level, message, line, source) => {
    const levels = ["log", "warn", "error"];
    console.log(
      `[renderer:${levels[level] ?? level}] ${message}  (${source}:${line})`
    );
  });
  win.webContents.on("render-process-gone", (_e, details) => {
    console.log("[renderer crashed]", details);
  });
  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL);
    win.webContents.openDevTools();
  } else {
    win.loadFile(path.join(RENDERER_DIST, "index.html"));
  }
}
ipcMain.on("menu:state", (_event, state) => {
  menuState = { ...menuState, ...state };
  buildMenu();
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
    win = null;
  }
});
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
app.whenReady().then(() => {
  protocol.handle("viv-file", async (request) => {
    const filePath = decodeURIComponent(new URL(request.url).pathname.slice(1));
    let fileSize;
    try {
      fileSize = (await stat(filePath)).size;
    } catch {
      console.warn("[viv-file] not found:", filePath);
      return new Response("Not found", { status: 404 });
    }
    const rangeHeader = request.headers.get("Range");
    const baseHeaders = {
      "Accept-Ranges": "bytes",
      "Content-Type": "application/octet-stream"
    };
    if (rangeHeader) {
      const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
      const start = m && m[1] ? parseInt(m[1], 10) : 0;
      const end = m && m[2] ? parseInt(m[2], 10) : fileSize - 1;
      if (start > end || start >= fileSize) {
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${fileSize}` }
        });
      }
      const stream2 = createReadStream(filePath, { start, end });
      return new Response(Readable.toWeb(stream2), {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${start}-${end}/${fileSize}`,
          "Content-Length": String(end - start + 1)
        }
      });
    }
    const stream = createReadStream(filePath);
    return new Response(Readable.toWeb(stream), {
      status: 200,
      headers: { ...baseHeaders, "Content-Length": String(fileSize) }
    });
  });
  buildMenu();
  createWindow();
});
export {
  MAIN_DIST,
  RENDERER_DIST,
  VITE_DEV_SERVER_URL
};
