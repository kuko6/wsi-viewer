var me = Object.defineProperty;
var ue = (e, t, n) => t in e ? me(e, t, { enumerable: !0, configurable: !0, writable: !0, value: n }) : e[t] = n;
var h = (e, t, n) => ue(e, typeof t != "symbol" ? t + "" : t, n);
import { ipcMain as u, app as f, BrowserWindow as A, dialog as w, net as he, protocol as Q, Menu as X } from "electron";
import { fileURLToPath as pe } from "node:url";
import d from "node:path";
import { createReadStream as J } from "node:fs";
import { readFile as Z, stat as K, mkdir as F, copyFile as fe, open as q, unlink as ge, writeFile as T, rename as we } from "node:fs/promises";
import { Readable as W } from "node:stream";
import { spawn as U } from "node:child_process";
import { createHash as ee } from "node:crypto";
const C = "builtin:vit_b_lm", k = "MicroSAM ViT-B LM", N = "vit_b_lm-1.2.pt", E = "https://uk1s3.embassy.ebi.ac.uk/public-datasets/bioimage.io/diplomatic-bug/1.2/files/vit_b.pt", O = "fe9252a29f3f4ea53c15a06de471e186", be = 16 * 1024 * 1024, ye = {
  uint8: 1,
  int8: 1,
  uint16: 2,
  int16: 2,
  uint32: 4,
  int32: 4,
  float32: 4,
  float64: 8
};
function M() {
  const e = process.env.SMART_SEGMENTATION_SIDECAR;
  return e || (f.isPackaged ? d.join(
    process.resourcesPath,
    "smart-segmentation",
    "smart-segmentation"
  ) : d.join(
    process.env.APP_ROOT ?? f.getAppPath(),
    "sidecar",
    "dist",
    "smart-segmentation",
    "smart-segmentation"
  ));
}
function I() {
  const e = d.join(f.getPath("userData"), "models");
  return {
    directory: e,
    model: d.join(e, N),
    temporary: d.join(e, `${N}.download`),
    manifest: d.join(e, `${N}.json`),
    customDirectory: d.join(e, "custom"),
    customLibrary: d.join(e, "custom-models.json")
  };
}
function p(e, t, n) {
  e.isDestroyed() || e.send("smart-segmentation:status", {
    requestId: t,
    ...n
  });
}
async function Se(e, t) {
  if (e.isDestroyed())
    throw new Error("Model download was canceled because the window was closed");
  p(e, t, {
    stage: "awaiting-model-consent",
    message: "Waiting for model download confirmation..."
  });
  const n = {
    type: "question",
    title: "Download Smart Segmentation Model?",
    message: "Smart Segment requires the vit_b_lm model weights.",
    detail: `The model will be downloaded once and stored in this app's data directory.

Download source:
${E}

Do you want to download it now?`,
    buttons: ["Download Model", "Cancel"],
    defaultId: 0,
    cancelId: 1,
    noLink: !0
  }, a = A.fromWebContents(e);
  if ((a ? await w.showMessageBox(a, n) : await w.showMessageBox(n)).response !== 0)
    throw new Error("Smart-segmentation model download was canceled");
}
async function R(e) {
  try {
    return await K(e), !0;
  } catch {
    return !1;
  }
}
async function S(e) {
  try {
    await ge(e);
  } catch {
  }
}
async function P(e) {
  const t = await q(e, "r"), n = ee("sha256"), a = Buffer.allocUnsafe(1024 * 1024);
  try {
    let s = 0, r = a.length;
    for (; r > 0 && (r = (await t.read(a, 0, a.length, s)).bytesRead, r !== 0); )
      n.update(a.subarray(0, r)), s += r;
  } finally {
    await t.close();
  }
  return n.digest("hex");
}
function te(e) {
  return e === "vit_b" || e === "vit_l" || e === "vit_h";
}
async function _() {
  try {
    const e = JSON.parse(
      await Z(I().customLibrary, "utf8")
    );
    return Array.isArray(e) ? e.filter((t) => {
      if (!t || typeof t != "object") return !1;
      const n = t;
      return typeof n.id == "string" && n.id.startsWith("custom:") && typeof n.name == "string" && te(n.modelType) && typeof n.fileName == "string" && d.basename(n.fileName) === n.fileName && typeof n.sha256 == "string" && /^[a-f0-9]{64}$/.test(n.sha256) && typeof n.importedAt == "string";
    }) : [];
  } catch {
    return [];
  }
}
async function ne(e) {
  const t = I();
  await F(t.directory, { recursive: !0 }), await T(t.customLibrary, JSON.stringify(e, null, 2));
}
function H(e) {
  return d.join(I().customDirectory, e.fileName);
}
async function v() {
  const e = I(), t = await _();
  return [
    {
      id: C,
      name: k,
      modelType: "vit_b",
      source: "download",
      available: await R(e.model),
      downloadUrl: E
    },
    ...await Promise.all(t.map(async (n) => ({
      id: n.id,
      name: n.name,
      modelType: n.modelType,
      source: "custom",
      available: await R(H(n))
    })))
  ];
}
function Ce(e) {
  const t = M();
  return new Promise((n, a) => {
    const s = U(t, ["--inspect-model", e], {
      stdio: ["ignore", "pipe", "pipe"]
    });
    let r = "", l = "";
    s.stdout.setEncoding("utf8"), s.stderr.setEncoding("utf8"), s.stdout.on("data", (c) => {
      r += c;
    }), s.stderr.on("data", (c) => {
      l += c;
    }), s.on("error", (c) => a(new Error(
      `Smart-segmentation sidecar is unavailable at ${t}: ${c.message}`
    ))), s.on("exit", (c) => {
      if (c !== 0) {
        a(new Error(l.trim() || "Model inspection failed"));
        return;
      }
      try {
        const m = JSON.parse(r);
        if (!te(m.modelType))
          throw new Error("The sidecar returned an unsupported model type");
        n(m.modelType);
      } catch (m) {
        a(m instanceof Error ? m : new Error("Model inspection failed"));
      }
    });
  });
}
async function ve(e) {
  const t = M();
  if (!await R(t))
    throw new Error(
      `Smart-segmentation runtime is unavailable at ${t}. Run "npm run build:sidecar" before importing a model.`
    );
  const n = A.fromWebContents(e), a = {
    title: "Add Smart Segmentation Model",
    properties: ["openFile"],
    filters: [
      { name: "SAM checkpoints", extensions: ["pt", "pth"] },
      { name: "All files", extensions: ["*"] }
    ]
  }, s = n ? await w.showOpenDialog(n, a) : await w.showOpenDialog(a);
  if (s.canceled || s.filePaths.length === 0)
    return { models: await v(), selectedModelId: null };
  const r = s.filePaths[0], l = await Ce(r), c = await P(r), m = `custom:${c}`, g = await _(), b = g.find((de) => de.id === m);
  if (b)
    return { models: await v(), selectedModelId: b.id };
  const y = I();
  await F(y.customDirectory, { recursive: !0 });
  const ie = d.extname(r).toLowerCase() === ".pth" ? ".pth" : ".pt", V = `${c}${ie}`, L = d.join(y.customDirectory, V);
  if (await fe(r, L), await P(L) !== c)
    throw await S(L), new Error("The imported model changed while it was being copied");
  const le = d.basename(r, d.extname(r)), ce = {
    id: m,
    name: le || `Custom ${l.toUpperCase()}`,
    modelType: l,
    fileName: V,
    sha256: c,
    importedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  return await ne([...g, ce]), { models: await v(), selectedModelId: m };
}
async function Ee(e) {
  try {
    const t = JSON.parse(await Z(e, "utf8"));
    return t.url !== E || t.officialXxh128 !== O || !/^[a-f0-9]{64}$/.test(t.sha256) ? null : t;
  } catch {
    return null;
  }
}
function Y(e) {
  const t = M();
  return new Promise((n, a) => {
    const s = U(
      t,
      [
        "--verify-model",
        e,
        "--expected-xxh128",
        O
      ],
      { stdio: ["ignore", "ignore", "pipe"] }
    );
    let r = "";
    s.stderr.setEncoding("utf8"), s.stderr.on("data", (l) => {
      r += l;
    }), s.on("error", (l) => {
      a(
        new Error(
          `Smart-segmentation sidecar is unavailable at ${t}: ${l.message}`
        )
      );
    }), s.on("exit", (l) => {
      l === 0 ? n() : a(new Error(r.trim() || "Model checksum verification failed"));
    });
  });
}
async function Re(e, t, n) {
  const a = await he.fetch(E, { redirect: "follow" });
  if (!a.ok || !a.body)
    throw new Error(`Model download failed with HTTP ${a.status}`);
  const s = Number(a.headers.get("content-length")) || 0, r = a.body.getReader(), l = await q(n, "w"), c = ee("sha256");
  let m = 0;
  try {
    let g = !1;
    for (; !g; ) {
      const b = await r.read();
      if (g = b.done, g) break;
      if (!b.value)
        throw new Error("Model download returned an empty stream chunk");
      const y = Buffer.from(b.value);
      await l.write(y), c.update(y), m += y.length, p(e, t, {
        stage: "downloading-model",
        message: s > 0 ? `Downloading smart-segmentation model (${Math.round(m / 1048576)} / ${Math.round(s / 1048576)} MB)...` : `Downloading smart-segmentation model (${Math.round(m / 1048576)} MB)...`,
        progress: s > 0 ? Math.min(1, m / s) : void 0
      });
    }
  } finally {
    await l.close();
  }
  if (s > 0 && m !== s)
    throw new Error(
      `Model download was incomplete (${m} of ${s} bytes)`
    );
  return c.digest("hex");
}
async function Ie(e, t) {
  const n = M();
  if (!await R(n))
    throw new Error(
      `Smart-segmentation runtime is unavailable at ${n}. Run "npm run build:sidecar" before using this feature.`
    );
  const a = I();
  await F(a.directory, { recursive: !0 });
  const s = await Ee(a.manifest);
  if (await R(a.model)) {
    if (p(e, t, {
      stage: "verifying-model",
      message: "Verifying cached smart-segmentation model..."
    }), s && await P(a.model) === s.sha256)
      return {
        id: C,
        name: k,
        modelType: "vit_b",
        path: a.model
      };
    try {
      await Y(a.model);
      const r = await P(a.model);
      return await T(a.manifest, JSON.stringify({
        url: E,
        officialXxh128: O,
        sha256: r,
        downloadedAt: (/* @__PURE__ */ new Date()).toISOString()
      }, null, 2)), {
        id: C,
        name: k,
        modelType: "vit_b",
        path: a.model
      };
    } catch {
      await S(a.model), await S(a.manifest);
    }
  }
  await S(a.temporary), await Se(e, t), p(e, t, {
    stage: "downloading-model",
    message: "Downloading smart-segmentation model...",
    progress: 0
  });
  try {
    const r = await Re(e, t, a.temporary);
    return p(e, t, {
      stage: "verifying-model",
      message: "Verifying downloaded model..."
    }), await Y(a.temporary), await we(a.temporary, a.model), await T(a.manifest, JSON.stringify({
      url: E,
      officialXxh128: O,
      sha256: r,
      downloadedAt: (/* @__PURE__ */ new Date()).toISOString()
    }, null, 2)), {
      id: C,
      name: k,
      modelType: "vit_b",
      path: a.model
    };
  } catch (r) {
    throw await S(a.temporary), r;
  }
}
const j = /* @__PURE__ */ new Set();
async function Pe(e, t, n) {
  if (!n || n === C)
    return Ie(e, t);
  const a = (await _()).find(
    (r) => r.id === n
  );
  if (!a)
    throw new Error("The selected smart-segmentation model is no longer available");
  const s = H(a);
  if (!await R(s))
    throw new Error(`The model file for "${a.name}" is missing`);
  if (!j.has(a.id)) {
    if (p(e, t, {
      stage: "verifying-model",
      message: `Verifying ${a.name}...`
    }), await P(s) !== a.sha256)
      throw new Error(`The model file for "${a.name}" failed checksum verification`);
    j.add(a.id);
  }
  return {
    id: a.id,
    name: a.name,
    modelType: a.modelType,
    path: s
  };
}
function Me(e) {
  if (Buffer.isBuffer(e)) return e;
  if (e instanceof ArrayBuffer) return Buffer.from(e);
  if (ArrayBuffer.isView(e))
    return Buffer.from(e.buffer, e.byteOffset, e.byteLength);
  throw new Error("Smart segmentation received an invalid pixel buffer");
}
function ke(e, t) {
  if (!e.requestId || typeof e.requestId != "string")
    throw new Error("Smart segmentation request is missing an id");
  if (!e.modelId || typeof e.modelId != "string")
    throw new Error("Smart segmentation request is missing a model");
  if (e.mode !== "nucleus" && e.mode !== "cluster")
    throw new Error("Smart segmentation target mode is invalid");
  if (!Number.isInteger(e.channelIndex) || e.channelIndex < 0)
    throw new Error("Smart segmentation channel is invalid");
  if (!Number.isInteger(e.attempt) || e.attempt < 0 || e.attempt > 2)
    throw new Error("Smart segmentation crop attempt is invalid");
  if (!Number.isInteger(e.width) || !Number.isInteger(e.height) || e.width < 2 || e.height < 2 || e.width > 1024 || e.height > 1024)
    throw new Error("Smart segmentation crop dimensions are invalid");
  const n = ye[e.dtype];
  if (!n) throw new Error("Smart segmentation pixel dtype is invalid");
  const a = e.width * e.height * n;
  if (t.byteLength !== a)
    throw new Error(
      `Smart segmentation pixel buffer has ${t.byteLength} bytes; expected ${a}`
    );
  if (!Number.isFinite(e.clickX) || !Number.isFinite(e.clickY) || e.clickX < 0 || e.clickY < 0 || e.clickX >= e.width || e.clickY >= e.height)
    throw new Error("Smart segmentation click is outside the crop");
  if (!Number.isFinite(e.sourceScaleX) || !Number.isFinite(e.sourceScaleY) || e.sourceScaleX <= 0 || e.sourceScaleY <= 0)
    throw new Error("Smart segmentation crop scale is invalid");
}
class Te {
  constructor() {
    h(this, "process", null);
    h(this, "modelId", null);
    h(this, "startPromise", null);
    h(this, "stdout", Buffer.alloc(0));
    h(this, "readyResolve", null);
    h(this, "readyReject", null);
    h(this, "responseResolve", null);
    h(this, "responseReject", null);
  }
  async start(t) {
    if (this.process && this.startPromise && this.modelId === t.id)
      return this.startPromise;
    this.process && this.dispose();
    const n = M();
    this.startPromise = new Promise((r, l) => {
      this.readyResolve = r, this.readyReject = l;
    });
    const a = [
      "--model",
      t.path,
      "--model-type",
      t.modelType,
      "--model-name",
      t.name
    ];
    t.id === C && a.push("--allow-unsafe-checkpoint");
    const s = U(n, a, {
      stdio: ["pipe", "pipe", "pipe"]
    });
    return this.process = s, this.modelId = t.id, s.stdout.on("data", (r) => this.consumeStdout(r)), s.stderr.setEncoding("utf8"), s.stderr.on("data", (r) => {
      console.warn(`[smart-segmentation] ${r.trimEnd()}`);
    }), s.on("error", (r) => this.failProcess(
      s,
      new Error(
        `Smart-segmentation sidecar is unavailable at ${n}: ${r.message}`
      )
    )), s.on("exit", (r, l) => this.failProcess(
      s,
      new Error(
        `Smart-segmentation sidecar exited (${l ?? r ?? "unknown"})`
      )
    )), this.startPromise;
  }
  async segment(t, n) {
    if (!this.process || !this.startPromise)
      throw new Error("Smart-segmentation sidecar has not been started");
    if (await this.startPromise, this.responseResolve)
      throw new Error("Smart-segmentation sidecar received concurrent requests");
    const a = new Promise((l, c) => {
      this.responseResolve = l, this.responseReject = c;
    }), s = Buffer.from(JSON.stringify({
      type: "segment",
      requestId: t.requestId,
      mode: t.mode,
      channelIndex: t.channelIndex,
      width: t.width,
      height: t.height,
      dtype: t.dtype,
      clickX: t.clickX,
      clickY: t.clickY,
      sourceScaleX: t.sourceScaleX,
      sourceScaleY: t.sourceScaleY,
      attempt: t.attempt,
      payloadLength: n.byteLength
    }), "utf8"), r = Buffer.allocUnsafe(4);
    return r.writeUInt32BE(s.byteLength), this.process.stdin.write(Buffer.concat([r, s, n])), a;
  }
  dispose() {
    const t = this.process;
    this.process = null, this.modelId = null, this.startPromise = null, this.stdout = Buffer.alloc(0), t && (t.removeAllListeners(), t.stdout.removeAllListeners(), t.stderr.removeAllListeners(), t.kill());
  }
  consumeStdout(t) {
    for (this.stdout = Buffer.concat([this.stdout, t]); this.stdout.byteLength >= 4; ) {
      const n = this.stdout.readUInt32BE(0);
      if (n <= 0 || n > be) {
        this.process && this.failProcess(
          this.process,
          new Error("Smart-segmentation sidecar protocol was corrupted")
        );
        return;
      }
      if (this.stdout.byteLength < n + 4) return;
      const a = this.stdout.subarray(4, n + 4);
      this.stdout = this.stdout.subarray(n + 4);
      let s;
      try {
        s = JSON.parse(a.toString("utf8"));
      } catch {
        this.process && this.failProcess(
          this.process,
          new Error("Smart-segmentation sidecar returned invalid JSON")
        );
        return;
      }
      this.handleMessage(s);
    }
  }
  handleMessage(t) {
    var n, a, s;
    if (t.type === "ready") {
      (n = this.readyResolve) == null || n.call(this, t), this.readyResolve = null, this.readyReject = null;
      return;
    }
    if (t.type === "error") {
      (a = this.responseReject) == null || a.call(this, new Error(t.message)), this.responseResolve = null, this.responseReject = null;
      return;
    }
    (s = this.responseResolve) == null || s.call(this, t), this.responseResolve = null, this.responseReject = null;
  }
  failProcess(t, n) {
    var a, s;
    this.process === t && ((a = this.readyReject) == null || a.call(this, n), (s = this.responseReject) == null || s.call(this, n), this.readyResolve = null, this.readyReject = null, this.responseResolve = null, this.responseReject = null, this.process = null, this.modelId = null, this.startPromise = null, this.stdout = Buffer.alloc(0));
  }
}
const x = new Te();
let G = Promise.resolve();
function D(e) {
  const t = G.then(e, e);
  return G = t.then(() => {
  }, () => {
  }), t;
}
async function Oe(e) {
  if (!e.startsWith("custom:"))
    throw new Error("The built-in smart-segmentation model cannot be removed");
  const t = await _(), n = t.find((a) => a.id === e);
  return n && (await S(H(n)), await ne(t.filter((a) => a.id !== e)), j.delete(e), x.dispose()), v();
}
function xe() {
  u.removeHandler("smart-segmentation:list-models"), u.removeHandler("smart-segmentation:import-model"), u.removeHandler("smart-segmentation:remove-model"), u.removeHandler("smart-segmentation:segment"), u.handle("smart-segmentation:list-models", () => v()), u.handle(
    "smart-segmentation:import-model",
    (e) => D(() => ve(e.sender))
  ), u.handle(
    "smart-segmentation:remove-model",
    (e, t) => D(() => {
      if (typeof t != "string")
        throw new Error("Invalid smart-segmentation model id");
      return Oe(t);
    })
  ), u.handle(
    "smart-segmentation:segment",
    (e, t) => (p(e.sender, t.requestId, {
      stage: "queued",
      message: "Queued for smart segmentation..."
    }), D(async () => {
      const n = Me(t.pixels);
      ke(t, n);
      const a = await Pe(
        e.sender,
        t.requestId,
        t.modelId
      );
      p(e.sender, t.requestId, {
        stage: "loading-model",
        message: `Loading ${a.name}...`
      });
      const s = await x.start(a);
      console.info("[smart-segmentation] runtime ready", {
        device: s.device,
        model: s.model,
        modelLoadMs: s.modelLoadMs
      }), p(e.sender, t.requestId, {
        stage: "running-inference",
        message: "Segmenting clicked object..."
      });
      const r = await x.segment(t, n);
      return {
        polygon: r.polygon,
        score: r.score,
        model: r.model,
        device: r.device,
        needsLargerCrop: r.needsLargerCrop,
        timings: r.timings
      };
    }))
  );
}
function Ae() {
  x.dispose();
}
Q.registerSchemesAsPrivileged([
  {
    scheme: "viv-file",
    privileges: {
      standard: !0,
      secure: !0,
      supportFetchAPI: !0,
      bypassCSP: !0,
      stream: !0,
      corsEnabled: !0
    }
  }
]);
const oe = d.dirname(pe(import.meta.url));
process.env.APP_ROOT = d.join(oe, "..");
const B = process.env.VITE_DEV_SERVER_URL, Je = d.join(process.env.APP_ROOT, "dist-electron"), ae = d.join(process.env.APP_ROOT, "dist");
process.env.VITE_PUBLIC = B ? d.join(process.env.APP_ROOT, "public") : ae;
let o, i = {
  hasImage: !1,
  hasSegmentation: !1,
  downcastEnabled: !1,
  canDowncast: !1,
  annotationTool: null,
  freehandMode: !1,
  hasRois: !1,
  hasSelectedRoi: !1,
  canCopyRoisToPanes: !1,
  canUndoRoiAction: !1,
  canCopySelectedRoiHistogram: !1,
  selectedRoiChannels: [],
  imageChannels: [],
  canClosePane: !1,
  canMirror: !1,
  canLink: !1,
  synchronized: !1
};
const _e = [{
  name: "TIFF / OME-TIFF",
  extensions: ["tif", "tiff", "ome.tif", "ome.tiff"]
}], z = [{
  name: "GeoJSON",
  extensions: ["geojson", "json"]
}];
function Le() {
  return [
    { label: "Full Size (100%)", scale: 1 },
    { label: "Half Size (50%)", scale: 0.5 },
    { label: "Quarter Size (25%)", scale: 0.25 }
  ].map(({ label: t, scale: n }) => ({
    label: t,
    click: () => Ne(n)
  }));
}
async function Ne(e) {
  if (!o) return;
  const t = await w.showMessageBox(o, {
    type: "question",
    title: "Export View",
    message: "Include visible overlays in the exported image?",
    detail: "Overlays include segmentation, annotations, selections, and edit handles.",
    buttons: ["Image Only", "Include Overlays", "Cancel"],
    defaultId: 0,
    cancelId: 2,
    noLink: !0
  });
  if (t.response === 2) return;
  const n = await w.showMessageBox(o, {
    type: "question",
    title: "Export View",
    message: "Add an image and channel legend?",
    detail: "The legend is appended to the right side of the exported PNG.",
    buttons: ["Include Legend", "No Legend", "Cancel"],
    defaultId: 0,
    cancelId: 2,
    noLink: !0
  });
  n.response !== 2 && o.webContents.send("menu:export-view", {
    scale: e,
    includeOverlays: t.response === 1,
    includeLegend: n.response === 0
  });
}
async function $(e, t) {
  if (!o) return;
  const n = await w.showOpenDialog(o, {
    properties: ["openFile"],
    filters: t
  });
  n.canceled || n.filePaths.length === 0 || o.webContents.send(e, n.filePaths[0]);
}
function se() {
  const e = process.platform === "darwin", t = [], n = i.selectedRoiChannels.length > 0 ? i.selectedRoiChannels.flatMap((s) => [
    {
      label: `Copy ${s.channelName}`,
      click: () => o == null ? void 0 : o.webContents.send(
        "menu:copy-selected-roi-channel-histogram",
        s.channelIndex
      )
    },
    {
      label: `Open ${s.channelName} Histogram`,
      click: () => o == null ? void 0 : o.webContents.send(
        "menu:open-selected-roi-channel-histogram",
        s.channelIndex
      )
    }
  ]) : [{ label: "No quantified channels", enabled: !1 }], a = i.imageChannels.length > 0 ? i.imageChannels.map((s) => ({
    label: s.channelName,
    click: () => o == null ? void 0 : o.webContents.send(
      "menu:open-channel-histogram",
      s.channelIndex
    )
  })) : [{ label: "No channels", enabled: !1 }];
  e && t.push({
    label: f.name,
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
  }), t.push({
    label: "File",
    submenu: [
      {
        label: "Open Image…",
        accelerator: "CmdOrCtrl+O",
        click: () => $("menu:open-image", _e)
      },
      {
        label: "Open Segmentation…",
        accelerator: "CmdOrCtrl+Shift+O",
        enabled: i.hasImage,
        click: () => $("menu:open-segmentation", z)
      },
      {
        label: "Import Annotations from GeoJSON…",
        enabled: i.hasImage,
        click: () => $("menu:open-segmentation", z)
      },
      {
        label: "Export Annotations as GeoJSON…",
        accelerator: "CmdOrCtrl+E",
        enabled: i.hasRois,
        click: () => o == null ? void 0 : o.webContents.send("menu:export-annotations")
      },
      {
        label: "Export View as PNG",
        enabled: i.hasImage,
        submenu: Le()
      },
      { type: "separator" },
      {
        label: "Close Segmentation",
        enabled: i.hasSegmentation,
        click: () => o == null ? void 0 : o.webContents.send("menu:close-segmentation")
      },
      {
        label: "Close Image",
        accelerator: "CmdOrCtrl+W",
        enabled: i.hasImage,
        click: () => o == null ? void 0 : o.webContents.send("menu:close-image")
      },
      { type: "separator" },
      e ? { role: "close" } : { role: "quit" }
    ]
  }), t.push({
    label: "Image",
    submenu: [
      {
        label: "Type",
        submenu: [
          {
            label: "8-bit",
            type: "radio",
            checked: i.downcastEnabled,
            enabled: i.hasImage && (i.canDowncast || i.downcastEnabled),
            click: () => o == null ? void 0 : o.webContents.send("menu:set-type", "uint8")
          },
          {
            label: "16-bit",
            type: "radio",
            checked: !i.downcastEnabled,
            enabled: i.hasImage,
            click: () => o == null ? void 0 : o.webContents.send("menu:set-type", "uint16")
          }
        ]
      },
      { type: "separator" },
      {
        label: "Morphology…",
        enabled: i.hasImage,
        click: () => o == null ? void 0 : o.webContents.send("menu:morphology")
      },
      {
        label: "Thresholding…",
        enabled: i.hasImage,
        click: () => o == null ? void 0 : o.webContents.send("menu:thresholding")
      },
      { type: "separator" },
      {
        label: "Expand Histogram",
        enabled: i.hasImage && i.imageChannels.length > 0,
        submenu: a
      }
    ]
  }), t.push({
    label: "Annotations",
    submenu: [
      {
        label: "Freehand Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+F",
        checked: i.annotationTool === "freehand",
        enabled: i.hasImage,
        click: () => o == null ? void 0 : o.webContents.send("menu:set-annotation-tool", "freehand")
      },
      {
        label: "Rectangle Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+R",
        checked: i.annotationTool === "rectangle",
        enabled: i.hasImage,
        click: () => o == null ? void 0 : o.webContents.send("menu:set-annotation-tool", "rectangle")
      },
      {
        label: "Polygon Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+P",
        checked: i.annotationTool === "polygon",
        enabled: i.hasImage,
        click: () => o == null ? void 0 : o.webContents.send("menu:set-annotation-tool", "polygon")
      },
      {
        label: "Ellipse Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+E",
        checked: i.annotationTool === "ellipse",
        enabled: i.hasImage,
        click: () => o == null ? void 0 : o.webContents.send("menu:set-annotation-tool", "ellipse")
      },
      {
        label: "Smart Segment Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+S",
        checked: i.annotationTool === "smart",
        enabled: i.hasImage,
        click: () => o == null ? void 0 : o.webContents.send("menu:set-annotation-tool", "smart")
      },
      {
        label: "Pan / Select Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+H",
        checked: i.annotationTool === null,
        enabled: i.hasImage,
        click: () => o == null ? void 0 : o.webContents.send("menu:set-annotation-tool", null)
      },
      { type: "separator" },
      {
        label: "Undo Annotation Change",
        accelerator: "CmdOrCtrl+Alt+Z",
        enabled: i.canUndoRoiAction,
        click: () => o == null ? void 0 : o.webContents.send("menu:undo-roi-action")
      },
      {
        label: "Delete Selected Annotation",
        accelerator: "Shift+Delete",
        enabled: i.hasSelectedRoi,
        click: () => o == null ? void 0 : o.webContents.send("menu:delete-selected-roi")
      },
      {
        label: "Clear Annotation Selection",
        enabled: i.hasSelectedRoi,
        click: () => o == null ? void 0 : o.webContents.send("menu:clear-roi-selection")
      },
      { type: "separator" },
      {
        label: "Copy Selected Annotation Histogram",
        accelerator: "CmdOrCtrl+C",
        enabled: i.canCopySelectedRoiHistogram,
        click: () => o == null ? void 0 : o.webContents.send("menu:copy-selected-roi-histogram")
      },
      {
        label: "Selected Annotation Channel Histograms",
        enabled: i.selectedRoiChannels.length > 0,
        submenu: n
      },
      {
        label: "Copy Annotations to Other Panes",
        accelerator: "CmdOrCtrl+Alt+C",
        enabled: i.hasRois && i.canCopyRoisToPanes,
        click: () => o == null ? void 0 : o.webContents.send("menu:copy-rois-to-panes")
      }
    ]
  }), t.push({
    label: "Pane",
    submenu: [
      {
        label: "Split Right",
        accelerator: "CmdOrCtrl+\\",
        click: () => o == null ? void 0 : o.webContents.send("menu:split")
      },
      {
        label: "Mirror to New Pane",
        accelerator: "CmdOrCtrl+Shift+M",
        enabled: i.canMirror,
        click: () => o == null ? void 0 : o.webContents.send("menu:mirror")
      },
      { type: "separator" },
      {
        label: "Match to First",
        enabled: i.canLink,
        click: () => o == null ? void 0 : o.webContents.send("menu:match-to-first")
      },
      {
        label: "Synchronize Movement",
        type: "checkbox",
        checked: i.synchronized,
        enabled: i.canLink,
        click: () => o == null ? void 0 : o.webContents.send("menu:toggle-sync")
      },
      { type: "separator" },
      {
        label: "Close Pane",
        accelerator: "CmdOrCtrl+Shift+W",
        enabled: i.canClosePane,
        click: () => o == null ? void 0 : o.webContents.send("menu:close-pane")
      }
    ]
  }), t.push({
    label: "View",
    submenu: [
      { role: "reload" },
      { role: "toggleDevTools" },
      { type: "separator" },
      { role: "togglefullscreen" }
    ]
  }), t.push({ role: "windowMenu" }), X.setApplicationMenu(X.buildFromTemplate(t));
}
function re() {
  o = new A({
    width: 1200,
    height: 800,
    icon: d.join(process.env.VITE_PUBLIC, "electron-vite.svg"),
    webPreferences: {
      preload: d.join(oe, "preload.mjs"),
      contextIsolation: !0,
      nodeIntegration: !1,
      webSecurity: !0
    }
  }), o.webContents.on("will-navigate", (e) => {
    e.preventDefault();
  }), o.webContents.on("console-message", (e, t, n, a, s) => {
    console.log(
      `[renderer:${["log", "warn", "error"][t] ?? t}] ${n}  (${s}:${a})`
    );
  }), o.webContents.on("render-process-gone", (e, t) => {
    console.log("[renderer crashed]", t);
  }), B ? (o.loadURL(B), o.webContents.openDevTools()) : o.loadFile(d.join(ae, "index.html"));
}
u.on("menu:state", (e, t) => {
  i = { ...i, ...t }, se();
});
u.handle("snapshot:save", async (e, t) => {
  if (!o || typeof t != "object" || t === null) return null;
  const n = t;
  if (typeof n.defaultPath != "string" || !(n.bytes instanceof Uint8Array))
    throw new Error("Invalid snapshot export request");
  const a = await w.showSaveDialog(o, {
    defaultPath: n.defaultPath,
    filters: [{
      name: "PNG Image",
      extensions: ["png"]
    }]
  });
  return a.canceled || !a.filePath ? null : (await T(a.filePath, n.bytes), a.filePath);
});
f.on("window-all-closed", () => {
  process.platform !== "darwin" && (f.quit(), o = null);
});
f.on("before-quit", () => {
  Ae();
});
f.on("activate", () => {
  A.getAllWindows().length === 0 && re();
});
f.whenReady().then(() => {
  xe(), Q.handle("viv-file", async (e) => {
    const t = decodeURIComponent(new URL(e.url).pathname.slice(1));
    let n;
    try {
      n = (await K(t)).size;
    } catch {
      return console.warn("[viv-file] not found:", t), new Response("Not found", { status: 404 });
    }
    const a = e.headers.get("Range"), s = {
      "Accept-Ranges": "bytes",
      "Content-Type": "application/octet-stream"
    };
    if (a) {
      const l = /bytes=(\d*)-(\d*)/.exec(a), c = l && l[1] ? parseInt(l[1], 10) : 0, m = l && l[2] ? parseInt(l[2], 10) : n - 1;
      if (c > m || c >= n)
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${n}` }
        });
      const g = J(t, { start: c, end: m });
      return new Response(W.toWeb(g), {
        status: 206,
        headers: {
          ...s,
          "Content-Range": `bytes ${c}-${m}/${n}`,
          "Content-Length": String(m - c + 1)
        }
      });
    }
    const r = J(t);
    return new Response(W.toWeb(r), {
      status: 200,
      headers: { ...s, "Content-Length": String(n) }
    });
  }), se(), re();
});
export {
  Je as MAIN_DIST,
  ae as RENDERER_DIST,
  B as VITE_DEV_SERVER_URL
};
