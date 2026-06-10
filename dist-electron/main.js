var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
import { ipcMain, app, BrowserWindow, dialog, net, protocol, Menu } from "electron";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat, mkdir, copyFile, open, unlink, writeFile, rename, realpath } from "node:fs/promises";
import { Readable } from "node:stream";
import { spawn } from "node:child_process";
const DEFAULT_MODEL_ID = "builtin:vit_b_lm";
const DEFAULT_MODEL_NAME = "MicroSAM ViT-B LM";
const MODEL_FILE_NAME = "vit_b_lm-1.2.pt";
const MODEL_URL = "https://uk1s3.embassy.ebi.ac.uk/public-datasets/bioimage.io/diplomatic-bug/1.2/files/vit_b.pt";
const MODEL_OFFICIAL_XXH128 = "fe9252a29f3f4ea53c15a06de471e186";
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const DTYPE_BYTES = {
  uint8: 1,
  int8: 1,
  uint16: 2,
  int16: 2,
  uint32: 4,
  int32: 4,
  float32: 4,
  float64: 8
};
function sidecarExecutablePath() {
  const configured = process.env.SMART_SEGMENTATION_SIDECAR;
  if (configured) return configured;
  if (app.isPackaged) {
    return path.join(
      process.resourcesPath,
      "smart-segmentation",
      "smart-segmentation"
    );
  }
  return path.join(
    process.env.APP_ROOT ?? app.getAppPath(),
    "sidecar",
    "dist",
    "smart-segmentation",
    "smart-segmentation"
  );
}
function modelPaths() {
  const directory = path.join(app.getPath("userData"), "models");
  return {
    directory,
    model: path.join(directory, MODEL_FILE_NAME),
    temporary: path.join(directory, `${MODEL_FILE_NAME}.download`),
    manifest: path.join(directory, `${MODEL_FILE_NAME}.json`),
    customDirectory: path.join(directory, "custom"),
    customLibrary: path.join(directory, "custom-models.json")
  };
}
function sendStatus(sender, requestId, status) {
  if (sender.isDestroyed()) return;
  sender.send("smart-segmentation:status", {
    requestId,
    ...status
  });
}
async function confirmModelDownload(sender, requestId) {
  if (sender.isDestroyed()) {
    throw new Error("Model download was canceled because the window was closed");
  }
  sendStatus(sender, requestId, {
    stage: "awaiting-model-consent",
    message: "Waiting for model download confirmation..."
  });
  const options = {
    type: "question",
    title: "Download Smart Segmentation Model?",
    message: "Smart Segment requires the vit_b_lm model weights.",
    detail: `The model will be downloaded once and stored in this app's data directory.

Download source:
${MODEL_URL}

Do you want to download it now?`,
    buttons: ["Download Model", "Cancel"],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  };
  const parent = BrowserWindow.fromWebContents(sender);
  const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  if (result.response !== 0) {
    throw new Error("Smart-segmentation model download was canceled");
  }
}
async function fileExists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}
async function unlinkIfPresent(filePath) {
  try {
    await unlink(filePath);
  } catch {
  }
}
async function sha256File(filePath) {
  const handle = await open(filePath, "r");
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let position = 0;
    let bytesRead = buffer.length;
    while (bytesRead > 0) {
      const readResult = await handle.read(buffer, 0, buffer.length, position);
      bytesRead = readResult.bytesRead;
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}
function isModelType(value) {
  return value === "vit_b" || value === "vit_l" || value === "vit_h";
}
async function readCustomModels() {
  try {
    const parsed = JSON.parse(
      await readFile(modelPaths().customLibrary, "utf8")
    );
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((record) => {
      if (!record || typeof record !== "object") return false;
      const candidate = record;
      return typeof candidate.id === "string" && candidate.id.startsWith("custom:") && typeof candidate.name === "string" && isModelType(candidate.modelType) && typeof candidate.fileName === "string" && path.basename(candidate.fileName) === candidate.fileName && typeof candidate.sha256 === "string" && /^[a-f0-9]{64}$/.test(candidate.sha256) && typeof candidate.importedAt === "string";
    });
  } catch {
    return [];
  }
}
async function writeCustomModels(models) {
  const paths = modelPaths();
  await mkdir(paths.directory, { recursive: true });
  await writeFile(paths.customLibrary, JSON.stringify(models, null, 2));
}
function customModelPath(record) {
  return path.join(modelPaths().customDirectory, record.fileName);
}
async function listModels() {
  const paths = modelPaths();
  const customModels = await readCustomModels();
  return [
    {
      id: DEFAULT_MODEL_ID,
      name: DEFAULT_MODEL_NAME,
      modelType: "vit_b",
      source: "download",
      available: await fileExists(paths.model),
      downloadUrl: MODEL_URL
    },
    ...await Promise.all(customModels.map(async (record) => ({
      id: record.id,
      name: record.name,
      modelType: record.modelType,
      source: "custom",
      available: await fileExists(customModelPath(record))
    })))
  ];
}
function inspectModel(filePath) {
  const executable = sidecarExecutablePath();
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ["--inspect-model", filePath], {
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => reject(new Error(
      `Smart-segmentation sidecar is unavailable at ${executable}: ${error.message}`
    )));
    child.on("exit", (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || "Model inspection failed"));
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        if (!isModelType(parsed.modelType)) {
          throw new Error("The sidecar returned an unsupported model type");
        }
        resolve(parsed.modelType);
      } catch (error) {
        reject(error instanceof Error ? error : new Error("Model inspection failed"));
      }
    });
  });
}
async function importCustomModel(sender) {
  const executable = sidecarExecutablePath();
  if (!await fileExists(executable)) {
    throw new Error(
      `Smart-segmentation runtime is unavailable at ${executable}. Run "npm run build:sidecar" before importing a model.`
    );
  }
  const parent = BrowserWindow.fromWebContents(sender);
  const options = {
    title: "Add Smart Segmentation Model",
    properties: ["openFile"],
    filters: [
      { name: "SAM checkpoints", extensions: ["pt", "pth"] },
      { name: "All files", extensions: ["*"] }
    ]
  };
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  if (result.canceled || result.filePaths.length === 0) {
    return { models: await listModels(), selectedModelId: null };
  }
  const sourcePath = result.filePaths[0];
  const modelType = await inspectModel(sourcePath);
  const sha256 = await sha256File(sourcePath);
  const id = `custom:${sha256}`;
  const existing = await readCustomModels();
  const duplicate = existing.find((record2) => record2.id === id);
  if (duplicate) {
    return { models: await listModels(), selectedModelId: duplicate.id };
  }
  const paths = modelPaths();
  await mkdir(paths.customDirectory, { recursive: true });
  const extension = path.extname(sourcePath).toLowerCase() === ".pth" ? ".pth" : ".pt";
  const fileName = `${sha256}${extension}`;
  const destination = path.join(paths.customDirectory, fileName);
  await copyFile(sourcePath, destination);
  if (await sha256File(destination) !== sha256) {
    await unlinkIfPresent(destination);
    throw new Error("The imported model changed while it was being copied");
  }
  const sourceName = path.basename(sourcePath, path.extname(sourcePath));
  const record = {
    id,
    name: sourceName || `Custom ${modelType.toUpperCase()}`,
    modelType,
    fileName,
    sha256,
    importedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  await writeCustomModels([...existing, record]);
  return { models: await listModels(), selectedModelId: id };
}
async function readModelManifest(filePath) {
  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8"));
    if (parsed.url !== MODEL_URL || parsed.officialXxh128 !== MODEL_OFFICIAL_XXH128 || !/^[a-f0-9]{64}$/.test(parsed.sha256)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
function verifyOfficialModelHash(filePath) {
  const executable = sidecarExecutablePath();
  return new Promise((resolve, reject) => {
    const child = spawn(
      executable,
      [
        "--verify-model",
        filePath,
        "--expected-xxh128",
        MODEL_OFFICIAL_XXH128
      ],
      { stdio: ["ignore", "ignore", "pipe"] }
    );
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      reject(
        new Error(
          `Smart-segmentation sidecar is unavailable at ${executable}: ${error.message}`
        )
      );
    });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || "Model checksum verification failed"));
    });
  });
}
async function downloadModel(sender, requestId, temporaryPath) {
  const response = await net.fetch(MODEL_URL, { redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new Error(`Model download failed with HTTP ${response.status}`);
  }
  const total = Number(response.headers.get("content-length")) || 0;
  const reader = response.body.getReader();
  const handle = await open(temporaryPath, "w");
  const hash = createHash("sha256");
  let received = 0;
  try {
    let done = false;
    while (!done) {
      const readResult = await reader.read();
      done = readResult.done;
      if (done) break;
      if (!readResult.value) {
        throw new Error("Model download returned an empty stream chunk");
      }
      const chunk = Buffer.from(readResult.value);
      await handle.write(chunk);
      hash.update(chunk);
      received += chunk.length;
      sendStatus(sender, requestId, {
        stage: "downloading-model",
        message: total > 0 ? `Downloading smart-segmentation model (${Math.round(received / 1048576)} / ${Math.round(total / 1048576)} MB)...` : `Downloading smart-segmentation model (${Math.round(received / 1048576)} MB)...`,
        progress: total > 0 ? Math.min(1, received / total) : void 0
      });
    }
  } finally {
    await handle.close();
  }
  if (total > 0 && received !== total) {
    throw new Error(
      `Model download was incomplete (${received} of ${total} bytes)`
    );
  }
  return hash.digest("hex");
}
async function ensureDefaultModel(sender, requestId) {
  const executable = sidecarExecutablePath();
  if (!await fileExists(executable)) {
    throw new Error(
      `Smart-segmentation runtime is unavailable at ${executable}. Run "npm run build:sidecar" before using this feature.`
    );
  }
  const paths = modelPaths();
  await mkdir(paths.directory, { recursive: true });
  const manifest = await readModelManifest(paths.manifest);
  if (await fileExists(paths.model)) {
    sendStatus(sender, requestId, {
      stage: "verifying-model",
      message: "Verifying cached smart-segmentation model..."
    });
    if (manifest && await sha256File(paths.model) === manifest.sha256) {
      return {
        id: DEFAULT_MODEL_ID,
        name: DEFAULT_MODEL_NAME,
        modelType: "vit_b",
        path: paths.model
      };
    }
    try {
      await verifyOfficialModelHash(paths.model);
      const sha256 = await sha256File(paths.model);
      await writeFile(paths.manifest, JSON.stringify({
        url: MODEL_URL,
        officialXxh128: MODEL_OFFICIAL_XXH128,
        sha256,
        downloadedAt: (/* @__PURE__ */ new Date()).toISOString()
      }, null, 2));
      return {
        id: DEFAULT_MODEL_ID,
        name: DEFAULT_MODEL_NAME,
        modelType: "vit_b",
        path: paths.model
      };
    } catch {
      await unlinkIfPresent(paths.model);
      await unlinkIfPresent(paths.manifest);
    }
  }
  await unlinkIfPresent(paths.temporary);
  await confirmModelDownload(sender, requestId);
  sendStatus(sender, requestId, {
    stage: "downloading-model",
    message: "Downloading smart-segmentation model...",
    progress: 0
  });
  try {
    const sha256 = await downloadModel(sender, requestId, paths.temporary);
    sendStatus(sender, requestId, {
      stage: "verifying-model",
      message: "Verifying downloaded model..."
    });
    await verifyOfficialModelHash(paths.temporary);
    await rename(paths.temporary, paths.model);
    await writeFile(paths.manifest, JSON.stringify({
      url: MODEL_URL,
      officialXxh128: MODEL_OFFICIAL_XXH128,
      sha256,
      downloadedAt: (/* @__PURE__ */ new Date()).toISOString()
    }, null, 2));
    return {
      id: DEFAULT_MODEL_ID,
      name: DEFAULT_MODEL_NAME,
      modelType: "vit_b",
      path: paths.model
    };
  } catch (error) {
    await unlinkIfPresent(paths.temporary);
    throw error;
  }
}
const verifiedCustomModels = /* @__PURE__ */ new Set();
async function ensureModel(sender, requestId, modelId) {
  if (!modelId || modelId === DEFAULT_MODEL_ID) {
    return ensureDefaultModel(sender, requestId);
  }
  const record = (await readCustomModels()).find(
    (candidate) => candidate.id === modelId
  );
  if (!record) {
    throw new Error("The selected smart-segmentation model is no longer available");
  }
  const modelPath = customModelPath(record);
  if (!await fileExists(modelPath)) {
    throw new Error(`The model file for "${record.name}" is missing`);
  }
  if (!verifiedCustomModels.has(record.id)) {
    sendStatus(sender, requestId, {
      stage: "verifying-model",
      message: `Verifying ${record.name}...`
    });
    if (await sha256File(modelPath) !== record.sha256) {
      throw new Error(`The model file for "${record.name}" failed checksum verification`);
    }
    verifiedCustomModels.add(record.id);
  }
  return {
    id: record.id,
    name: record.name,
    modelType: record.modelType,
    path: modelPath
  };
}
function requestPixelBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new Error("Smart segmentation received an invalid pixel buffer");
}
function validateRequest(request, pixels) {
  if (!request.requestId || typeof request.requestId !== "string") {
    throw new Error("Smart segmentation request is missing an id");
  }
  if (!request.modelId || typeof request.modelId !== "string") {
    throw new Error("Smart segmentation request is missing a model");
  }
  if (request.mode !== "nucleus" && request.mode !== "cluster") {
    throw new Error("Smart segmentation target mode is invalid");
  }
  if (!Number.isInteger(request.channelIndex) || request.channelIndex < 0) {
    throw new Error("Smart segmentation channel is invalid");
  }
  if (!Number.isInteger(request.attempt) || request.attempt < 0 || request.attempt > 2) {
    throw new Error("Smart segmentation crop attempt is invalid");
  }
  if (!Number.isInteger(request.width) || !Number.isInteger(request.height) || request.width < 2 || request.height < 2 || request.width > 1024 || request.height > 1024) {
    throw new Error("Smart segmentation crop dimensions are invalid");
  }
  const bytesPerPixel = DTYPE_BYTES[request.dtype];
  if (!bytesPerPixel) throw new Error("Smart segmentation pixel dtype is invalid");
  const expectedBytes = request.width * request.height * bytesPerPixel;
  if (pixels.byteLength !== expectedBytes) {
    throw new Error(
      `Smart segmentation pixel buffer has ${pixels.byteLength} bytes; expected ${expectedBytes}`
    );
  }
  if (!Number.isFinite(request.clickX) || !Number.isFinite(request.clickY) || request.clickX < 0 || request.clickY < 0 || request.clickX >= request.width || request.clickY >= request.height) {
    throw new Error("Smart segmentation click is outside the crop");
  }
  if (!Number.isFinite(request.sourceScaleX) || !Number.isFinite(request.sourceScaleY) || request.sourceScaleX <= 0 || request.sourceScaleY <= 0) {
    throw new Error("Smart segmentation crop scale is invalid");
  }
}
class SidecarClient {
  constructor() {
    __publicField(this, "process", null);
    __publicField(this, "modelId", null);
    __publicField(this, "startPromise", null);
    __publicField(this, "stdout", Buffer.alloc(0));
    __publicField(this, "readyResolve", null);
    __publicField(this, "readyReject", null);
    __publicField(this, "responseResolve", null);
    __publicField(this, "responseReject", null);
  }
  async start(model) {
    if (this.process && this.startPromise && this.modelId === model.id) {
      return this.startPromise;
    }
    if (this.process) this.dispose();
    const executable = sidecarExecutablePath();
    this.startPromise = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    const args = [
      "--model",
      model.path,
      "--model-type",
      model.modelType,
      "--model-name",
      model.name
    ];
    if (model.id === DEFAULT_MODEL_ID) args.push("--allow-unsafe-checkpoint");
    const child = spawn(executable, args, {
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.process = child;
    this.modelId = model.id;
    child.stdout.on("data", (chunk) => this.consumeStdout(chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      console.warn(`[smart-segmentation] ${chunk.trimEnd()}`);
    });
    child.on("error", (error) => this.failProcess(
      child,
      new Error(
        `Smart-segmentation sidecar is unavailable at ${executable}: ${error.message}`
      )
    ));
    child.on("exit", (code, signal) => this.failProcess(
      child,
      new Error(
        `Smart-segmentation sidecar exited (${signal ?? code ?? "unknown"})`
      )
    ));
    return this.startPromise;
  }
  async segment(request, pixels) {
    if (!this.process || !this.startPromise) {
      throw new Error("Smart-segmentation sidecar has not been started");
    }
    await this.startPromise;
    if (this.responseResolve) {
      throw new Error("Smart-segmentation sidecar received concurrent requests");
    }
    const response = new Promise((resolve, reject) => {
      this.responseResolve = resolve;
      this.responseReject = reject;
    });
    const header = Buffer.from(JSON.stringify({
      type: "segment",
      requestId: request.requestId,
      mode: request.mode,
      channelIndex: request.channelIndex,
      width: request.width,
      height: request.height,
      dtype: request.dtype,
      clickX: request.clickX,
      clickY: request.clickY,
      sourceScaleX: request.sourceScaleX,
      sourceScaleY: request.sourceScaleY,
      attempt: request.attempt,
      payloadLength: pixels.byteLength
    }), "utf8");
    const length = Buffer.allocUnsafe(4);
    length.writeUInt32BE(header.byteLength);
    this.process.stdin.write(Buffer.concat([length, header, pixels]));
    return response;
  }
  dispose() {
    const child = this.process;
    this.process = null;
    this.modelId = null;
    this.startPromise = null;
    this.stdout = Buffer.alloc(0);
    if (child) {
      child.removeAllListeners();
      child.stdout.removeAllListeners();
      child.stderr.removeAllListeners();
      child.kill();
    }
  }
  consumeStdout(chunk) {
    this.stdout = Buffer.concat([this.stdout, chunk]);
    while (this.stdout.byteLength >= 4) {
      const length = this.stdout.readUInt32BE(0);
      if (length <= 0 || length > MAX_RESPONSE_BYTES) {
        if (this.process) {
          this.failProcess(
            this.process,
            new Error("Smart-segmentation sidecar protocol was corrupted")
          );
        }
        return;
      }
      if (this.stdout.byteLength < length + 4) return;
      const body = this.stdout.subarray(4, length + 4);
      this.stdout = this.stdout.subarray(length + 4);
      let message;
      try {
        message = JSON.parse(body.toString("utf8"));
      } catch {
        if (this.process) {
          this.failProcess(
            this.process,
            new Error("Smart-segmentation sidecar returned invalid JSON")
          );
        }
        return;
      }
      this.handleMessage(message);
    }
  }
  handleMessage(message) {
    var _a, _b, _c;
    if (message.type === "ready") {
      (_a = this.readyResolve) == null ? void 0 : _a.call(this, message);
      this.readyResolve = null;
      this.readyReject = null;
      return;
    }
    if (message.type === "error") {
      (_b = this.responseReject) == null ? void 0 : _b.call(this, new Error(message.message));
      this.responseResolve = null;
      this.responseReject = null;
      return;
    }
    (_c = this.responseResolve) == null ? void 0 : _c.call(this, message);
    this.responseResolve = null;
    this.responseReject = null;
  }
  failProcess(child, error) {
    var _a, _b;
    if (this.process !== child) return;
    (_a = this.readyReject) == null ? void 0 : _a.call(this, error);
    (_b = this.responseReject) == null ? void 0 : _b.call(this, error);
    this.readyResolve = null;
    this.readyReject = null;
    this.responseResolve = null;
    this.responseReject = null;
    this.process = null;
    this.modelId = null;
    this.startPromise = null;
    this.stdout = Buffer.alloc(0);
  }
}
const sidecar = new SidecarClient();
let queue = Promise.resolve();
function enqueue(task) {
  const result = queue.then(task, task);
  queue = result.then(() => void 0, () => void 0);
  return result;
}
async function removeCustomModel(modelId) {
  if (!modelId.startsWith("custom:")) {
    throw new Error("The built-in smart-segmentation model cannot be removed");
  }
  const models = await readCustomModels();
  const record = models.find((candidate) => candidate.id === modelId);
  if (!record) return listModels();
  await unlinkIfPresent(customModelPath(record));
  await writeCustomModels(models.filter((candidate) => candidate.id !== modelId));
  verifiedCustomModels.delete(modelId);
  sidecar.dispose();
  return listModels();
}
function registerSmartSegmentationIpc() {
  ipcMain.removeHandler("smart-segmentation:list-models");
  ipcMain.removeHandler("smart-segmentation:import-model");
  ipcMain.removeHandler("smart-segmentation:remove-model");
  ipcMain.removeHandler("smart-segmentation:segment");
  ipcMain.handle("smart-segmentation:list-models", () => listModels());
  ipcMain.handle(
    "smart-segmentation:import-model",
    (event) => enqueue(() => importCustomModel(event.sender))
  );
  ipcMain.handle(
    "smart-segmentation:remove-model",
    (_event, modelId) => enqueue(() => {
      if (typeof modelId !== "string") {
        throw new Error("Invalid smart-segmentation model id");
      }
      return removeCustomModel(modelId);
    })
  );
  ipcMain.handle(
    "smart-segmentation:segment",
    (event, request) => {
      sendStatus(event.sender, request.requestId, {
        stage: "queued",
        message: "Queued for smart segmentation..."
      });
      return enqueue(async () => {
        const pixels = requestPixelBuffer(request.pixels);
        validateRequest(request, pixels);
        const model = await ensureModel(
          event.sender,
          request.requestId,
          request.modelId
        );
        sendStatus(event.sender, request.requestId, {
          stage: "loading-model",
          message: `Loading ${model.name}...`
        });
        const ready = await sidecar.start(model);
        console.info("[smart-segmentation] runtime ready", {
          device: ready.device,
          model: ready.model,
          modelLoadMs: ready.modelLoadMs
        });
        sendStatus(event.sender, request.requestId, {
          stage: "running-inference",
          message: "Segmenting clicked object..."
        });
        const result = await sidecar.segment(request, pixels);
        return {
          polygon: result.polygon,
          score: result.score,
          model: result.model,
          device: result.device,
          needsLargerCrop: result.needsLargerCrop,
          timings: result.timings
        };
      });
    }
  );
}
function disposeSmartSegmentation() {
  sidecar.dispose();
}
const MAX_HEADER_BYTES = 1024 * 1024;
const MAX_TILE_BYTES = 3 * 256 * 256;
function executablePath() {
  const configured = process.env.OPENSLIDE_SIDECAR;
  if (configured) return configured;
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "open-slide", "open-slide");
  }
  return path.join(
    process.env.APP_ROOT ?? app.getAppPath(),
    "sidecar",
    "dist",
    "open-slide",
    "open-slide"
  );
}
class OpenSlideManager {
  constructor() {
    __publicField(this, "child", null);
    __publicField(this, "buffer", Buffer.alloc(0));
    __publicField(this, "pending", null);
    __publicField(this, "queue", Promise.resolve());
    __publicField(this, "handles", /* @__PURE__ */ new Set());
  }
  ensureChild() {
    if (this.child && !this.child.killed) return this.child;
    const child = spawn(executablePath(), [], { stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    this.buffer = Buffer.alloc(0);
    child.stdout.on("data", (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.consumeResponse();
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      console.warn(`[open-slide] ${chunk.trimEnd()}`);
    });
    child.on("error", (error) => {
      const detail = error.code === "ENOENT" ? "OpenSlide runtime is unavailable. Run npm run build:sidecar before opening SVS/SCN files." : error.message;
      this.failChild(new Error(detail));
    });
    child.on("exit", (code, signal) => {
      this.failChild(
        new Error(`OpenSlide sidecar exited (${signal ?? code ?? "unknown"})`)
      );
    });
    return child;
  }
  failChild(error) {
    var _a;
    const child = this.child;
    (_a = this.pending) == null ? void 0 : _a.reject(error);
    this.pending = null;
    this.child = null;
    this.buffer = Buffer.alloc(0);
    this.handles.clear();
    if (child && !child.killed) child.kill();
  }
  consumeResponse() {
    if (!this.pending || this.buffer.length < 4) return;
    const headerLength = this.buffer.readUInt32BE(0);
    if (headerLength <= 0 || headerLength > MAX_HEADER_BYTES) {
      this.failChild(new Error("OpenSlide sidecar returned an invalid frame"));
      return;
    }
    if (this.buffer.length < 4 + headerLength) return;
    let response;
    try {
      response = JSON.parse(
        this.buffer.subarray(4, 4 + headerLength).toString("utf8")
      );
    } catch {
      this.failChild(new Error("OpenSlide sidecar returned invalid JSON"));
      return;
    }
    const payloadLength = response.payloadLength ?? 0;
    if (payloadLength < 0 || payloadLength > MAX_TILE_BYTES) {
      this.failChild(new Error("OpenSlide sidecar returned an oversized tile"));
      return;
    }
    const frameLength = 4 + headerLength + payloadLength;
    if (this.buffer.length < frameLength) return;
    const payload = this.buffer.subarray(4 + headerLength, frameLength);
    this.buffer = this.buffer.subarray(frameLength);
    const pending = this.pending;
    this.pending = null;
    if (!response.ok) {
      pending.reject(new Error(response.error || "OpenSlide request failed"));
    } else {
      pending.resolve({ response, payload });
    }
  }
  request(message, guard) {
    const run = () => new Promise((resolve, reject) => {
      try {
        guard == null ? void 0 : guard();
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      const child = this.ensureChild();
      const body = Buffer.from(JSON.stringify(message), "utf8");
      const prefix = Buffer.allocUnsafe(4);
      prefix.writeUInt32BE(body.length);
      this.pending = { resolve, reject };
      child.stdin.write(Buffer.concat([prefix, body]), (error) => {
        if (error && this.pending) {
          this.pending = null;
          reject(error);
        }
      });
    });
    const result = this.queue.then(run, run);
    this.queue = result.then(() => void 0, () => void 0);
    return result;
  }
  async open(filePath) {
    if (!path.isAbsolute(filePath)) throw new Error("Slide path must be absolute");
    const lower = filePath.toLowerCase();
    if (!lower.endsWith(".svs") && !lower.endsWith(".scn")) {
      throw new Error("OpenSlide input must be an SVS or SCN file");
    }
    const { response } = await this.request({ type: "open", path: filePath });
    const info = response.result;
    if (!(info == null ? void 0 : info.handleId) || !Array.isArray(info.levelDimensions)) {
      throw new Error("OpenSlide sidecar returned incomplete metadata");
    }
    this.handles.add(info.handleId);
    return info;
  }
  async close(handleId) {
    if (!this.handles.delete(handleId)) return;
    try {
      await this.request({ type: "close", handleId });
    } catch {
    }
  }
  async tile(handleId, level, x, y, request) {
    if (!this.handles.has(handleId)) {
      throw new Error("OpenSlide handle is stale or has been closed");
    }
    for (const value of [level, x, y]) {
      if (!Number.isInteger(value) || value < 0) {
        throw new Error("Invalid OpenSlide tile coordinates");
      }
    }
    if (request == null ? void 0 : request.signal.aborted) throw new DOMException("Tile request aborted", "AbortError");
    const result = await this.request(
      { type: "tile", handleId, level, x, y },
      () => {
        if (!this.handles.has(handleId)) {
          throw new Error("OpenSlide handle is stale or has been closed");
        }
        if (request == null ? void 0 : request.signal.aborted) {
          throw new DOMException("Tile request aborted", "AbortError");
        }
      }
    );
    if (request == null ? void 0 : request.signal.aborted) throw new DOMException("Tile request aborted", "AbortError");
    return result.payload;
  }
  dispose() {
    var _a;
    const child = this.child;
    this.child = null;
    this.handles.clear();
    (_a = this.pending) == null ? void 0 : _a.reject(new Error("OpenSlide sidecar was stopped"));
    this.pending = null;
    if (child && !child.killed) child.kill();
  }
}
const manager = new OpenSlideManager();
function registerOpenSlideIpc() {
  ipcMain.removeHandler("image:open-slide");
  ipcMain.removeHandler("image:close-slide");
  ipcMain.handle("image:open-slide", (_event, filePath) => {
    if (typeof filePath !== "string") throw new Error("Invalid slide path");
    return manager.open(filePath);
  });
  ipcMain.handle("image:close-slide", (_event, handleId) => {
    if (typeof handleId !== "string") return;
    return manager.close(handleId);
  });
}
async function handleOpenSlideProtocol(request) {
  try {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (parts.length !== 3) return new Response("Invalid tile URL", { status: 400 });
    const [level, x, y] = parts.map(Number);
    const payload = await manager.tile(url.host, level, x, y, request);
    return new Response(new Uint8Array(payload), {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "no-store"
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return new Response(message, { status: 500 });
  }
}
function disposeOpenSlide() {
  manager.dispose();
}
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
  },
  {
    scheme: "viv-zarr",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      stream: true,
      corsEnabled: true
    }
  },
  {
    scheme: "viv-openslide",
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
  name: "Microscopy images",
  extensions: ["tif", "tiff", "ome.tif", "ome.tiff", "png", "svs", "scn"]
}];
const SEGMENTATION_FILTERS = [{
  name: "GeoJSON",
  extensions: ["geojson", "json"]
}];
function snapshotResolutionItems() {
  const items = [
    { label: "Original View Size", scale: 1 },
    { label: "Medium (50%)", scale: 0.5 },
    { label: "Small (25%)", scale: 0.25 }
  ];
  return items.map(({ label, scale }) => ({
    label,
    click: () => win == null ? void 0 : win.webContents.send("menu:export-view-options", scale)
  }));
}
async function pickAndSend(channel, filters) {
  if (!win) return;
  const result = await dialog.showOpenDialog(win, {
    properties: ["openFile"],
    filters
  });
  if (result.canceled || result.filePaths.length === 0) return;
  win.webContents.send(channel, result.filePaths[0]);
}
async function pickDirectoryAndSend(channel) {
  if (!win) return;
  const result = await dialog.showOpenDialog(win, {
    properties: ["openDirectory"],
    title: "Open OME-Zarr Dataset"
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
        label: "Open OME-Zarr Dataset…",
        click: () => pickDirectoryAndSend("menu:open-image")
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
      {
        label: "Export View as PNG",
        enabled: menuState.hasImage,
        submenu: snapshotResolutionItems()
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
        label: "Smart Segment Tool",
        type: "radio",
        accelerator: "CmdOrCtrl+Shift+S",
        checked: menuState.annotationTool === "smart",
        enabled: menuState.hasImage,
        click: () => win == null ? void 0 : win.webContents.send("menu:set-annotation-tool", "smart")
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
ipcMain.handle("snapshot:save", async (_event, payload) => {
  if (!win || typeof payload !== "object" || payload === null) return null;
  const candidate = payload;
  if (typeof candidate.defaultPath !== "string" || !(candidate.bytes instanceof Uint8Array)) {
    throw new Error("Invalid snapshot export request");
  }
  const result = await dialog.showSaveDialog(win, {
    defaultPath: candidate.defaultPath,
    filters: [{
      name: "PNG Image",
      extensions: ["png"]
    }]
  });
  if (result.canceled || !result.filePath) return null;
  await writeFile(result.filePath, candidate.bytes);
  return result.filePath;
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
    win = null;
  }
});
app.on("before-quit", () => {
  disposeSmartSegmentation();
  disposeOpenSlide();
});
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
app.whenReady().then(() => {
  registerSmartSegmentationIpc();
  registerOpenSlideIpc();
  const zarrRoots = /* @__PURE__ */ new Map();
  ipcMain.removeHandler("image:register-zarr");
  ipcMain.removeHandler("image:release-zarr");
  ipcMain.handle("image:register-zarr", async (_event, rootPath) => {
    if (typeof rootPath !== "string" || !path.isAbsolute(rootPath)) {
      throw new Error("OME-Zarr path must be absolute");
    }
    const resolved = await realpath(rootPath);
    const info = await stat(resolved);
    if (!info.isDirectory()) throw new Error("OME-Zarr dataset must be a directory");
    const lower = path.basename(resolved).toLowerCase();
    if (!lower.endsWith(".zarr")) {
      throw new Error("Selected directory must end in .zarr");
    }
    const id = randomUUID();
    zarrRoots.set(id, resolved);
    return { id, url: `viv-zarr://${id}/` };
  });
  ipcMain.handle("image:release-zarr", (_event, id) => {
    if (typeof id === "string") zarrRoots.delete(id);
  });
  ipcMain.removeAllListeners("image:pick-zarr");
  ipcMain.on("image:pick-zarr", () => {
    void pickDirectoryAndSend("menu:open-image");
  });
  protocol.handle("viv-zarr", async (request) => {
    try {
      const url = new URL(request.url);
      const root = zarrRoots.get(url.host);
      if (!root) return new Response("OME-Zarr dataset is no longer open", { status: 404 });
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
        Readable.toWeb(createReadStream(resolved)),
        {
          status: 200,
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(info.size)
          }
        }
      );
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
  protocol.handle("viv-openslide", handleOpenSlideProtocol);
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
