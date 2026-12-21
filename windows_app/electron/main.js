"use strict";

const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain } = require("electron");
const { spawn, execFile } = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");

const SERVER_HOST = "127.0.0.1";
const SERVER_PORT = Number(process.env.SONGWRITER_PORT || 8765);
const HEALTH_URL = `http://${SERVER_HOST}:${SERVER_PORT}/api/health`;

function resolveAppPaths() {
  const packaged = app.isPackaged;
  const installRoot = packaged
    ? path.dirname(process.execPath)
    : path.resolve(__dirname, "..");
  const resourcesRoot = packaged ? process.resourcesPath : installRoot;
  const dataRoot = process.env.SONGWRITER_DATA_DIR || path.join(installRoot, "data");
  const modelsRoot =
    process.env.SONGWRITER_RESOURCES_MODELS_DIR ||
    path.join(resourcesRoot, "resources", "models");
  const pythonExe = packaged
    ? path.join(resourcesRoot, "runtime", "python", "python.exe")
    : fs.existsSync(path.join(installRoot, "runtime", "python", "python.exe"))
      ? path.join(installRoot, "runtime", "python", "python.exe")
      : process.platform === "win32"
        ? "python"
        : "python3";

  return {
    packaged,
    installRoot,
    resourcesRoot,
    dataRoot,
    modelsRoot,
    pythonExe,
  };
}

// Keep Electron/Chromium userData & cache strictly on the install drive (never C:)
const BOOT_PATHS = resolveAppPaths();
const ELECTRON_DATA_DIR = path.join(BOOT_PATHS.dataRoot, "electron_user_data");
try {
  fs.mkdirSync(ELECTRON_DATA_DIR, { recursive: true });
  app.setPath("userData", ELECTRON_DATA_DIR);
  app.setPath("sessionData", path.join(ELECTRON_DATA_DIR, "session"));
} catch {
  // Ignore if running in read-only test harness
}

let pyProc = null;
let mainWindow = null;

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

function buildDDriveEnv(paths) {
  const cacheDir = ensureDir(path.join(paths.dataRoot, "cache"));
  const tmpDir = ensureDir(path.join(cacheDir, "tmp"));
  const voicesDir = ensureDir(path.join(paths.dataRoot, "voices"));
  const hfHome = ensureDir(path.join(cacheDir, "hf"));
  const torchHome = ensureDir(path.join(cacheDir, "torch"));
  const pipCache = ensureDir(path.join(cacheDir, "pip"));
  const numbaCache = ensureDir(path.join(cacheDir, "numba"));
  const ortCache = ensureDir(path.join(cacheDir, "ort"));

  return {
    ...process.env,
    SONGWRITER_ROOT: paths.installRoot,
    SONGWRITER_DATA_DIR: paths.dataRoot,
    SONGWRITER_VOICES_DIR: voicesDir,
    SONGWRITER_RESOURCES_MODELS_DIR: paths.modelsRoot,
    SONGWRITER_HOST: SERVER_HOST,
    SONGWRITER_PORT: String(SERVER_PORT),
    HF_HOME: hfHome,
    TORCH_HOME: torchHome,
    TRANSFORMERS_CACHE: hfHome,
    TEMP: tmpDir,
    TMP: tmpDir,
    PIP_CACHE_DIR: pipCache,
    NUMBA_CACHE_DIR: numbaCache,
    ORT_CACHE_DIR: ortCache,
    HF_HUB_OFFLINE: "1",
    TRANSFORMERS_OFFLINE: "1",
    PYTHONNOUSERSITE: "1",
    PYTHONPATH: paths.resourcesRoot,
  };
}

function waitForHealth(timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      const req = http.get(HEALTH_URL, (res) => {
        res.resume();
        if (res.statusCode === 200) {
          resolve(true);
          return;
        }
        retry();
      });
      req.on("error", retry);
      req.setTimeout(1500, () => {
        req.destroy();
        retry();
      });
    };

    const retry = () => {
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`Local Python server did not become healthy within ${timeoutMs}ms.`));
        return;
      }
      setTimeout(poll, 250);
    };
    poll();
  });
}

function startPythonBackend(paths) {
  const env = buildDDriveEnv(paths);
  pyProc = spawn(paths.pythonExe, ["-m", "app.server"], {
    cwd: paths.resourcesRoot,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  pyProc.stdout?.on("data", (chunk) => {
    process.stdout.write(`[py] ${chunk}`);
  });
  pyProc.stderr?.on("data", (chunk) => {
    process.stderr.write(`[py] ${chunk}`);
  });
}

function stopPythonBackend() {
  if (!pyProc) return;
  const pid = pyProc.pid;
  pyProc = null;
  if (!pid) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], () => {});
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: "#0e0e10",
    title: "AI Songwriter Studio",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.js"),
    },
  });

  mainWindow.webContents.on("context-menu", (_event, params) => {
    const template = [];
    if (params.isEditable) {
      template.push(
        { role: "cut", enabled: params.editFlags.canCut },
        { role: "copy", enabled: params.editFlags.canCopy },
        { role: "paste", enabled: params.editFlags.canPaste },
        { type: "separator" },
        { role: "selectAll", enabled: params.editFlags.canSelectAll }
      );
    } else if (params.selectionText && params.selectionText.trim().length > 0) {
      template.push(
        { role: "copy", enabled: params.editFlags.canCopy },
        { role: "selectAll" }
      );
    }
    if (template.length > 0) {
      Menu.buildFromTemplate(template).popup({ window: mainWindow });
    }
  });

  await mainWindow.loadURL(`http://${SERVER_HOST}:${SERVER_PORT}/`);
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    ipcMain.handle("clipboard:readText", () => {
      try {
        return clipboard.readText() || "";
      } catch {
        return "";
      }
    });
    ipcMain.handle("clipboard:writeText", (_event, text) => {
      try {
        clipboard.writeText(String(text ?? ""));
        return true;
      } catch {
        return false;
      }
    });
    startPythonBackend(BOOT_PATHS);
    try {
      await waitForHealth(35000);
      await createWindow();
    } catch (err) {
      dialog.showErrorBox(
        "AI Songwriter Studio Startup Error",
        `Could not launch offline Python backend at ${BOOT_PATHS.installRoot}.\n\n${err.message}`
      );
      stopPythonBackend();
      app.quit();
    }
  });

  app.on("before-quit", () => {
    stopPythonBackend();
  });

  app.on("window-all-closed", () => {
    stopPythonBackend();
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
}
