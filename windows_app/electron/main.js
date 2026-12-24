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
let companionWindow = null;
let lastCompanionBounds = { x: 860, y: 80, width: 460, height: 680 };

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
    ipcMain.handle("protools:openCompanion", async (_event, opts = {}) => {
      const b = opts.bounds && typeof opts.bounds === "object" ? opts.bounds : lastCompanionBounds;
      const x = Number.isFinite(Number(b.x)) ? Math.round(Number(b.x)) : 860;
      const y = Number.isFinite(Number(b.y)) ? Math.round(Number(b.y)) : 80;
      const width = Number.isFinite(Number(b.width)) ? Math.max(340, Math.round(Number(b.width))) : 460;
      const height = Number.isFinite(Number(b.height)) ? Math.max(420, Math.round(Number(b.height))) : 680;
      lastCompanionBounds = { x, y, width, height };
      if (companionWindow && !companionWindow.isDestroyed()) {
        companionWindow.setBounds(lastCompanionBounds);
        companionWindow.setAlwaysOnTop(true, "floating");
        companionWindow.show();
        companionWindow.focus();
        return { ok: true, reused: true, bounds: lastCompanionBounds };
      }
      companionWindow = new BrowserWindow({
        x,
        y,
        width,
        height,
        minWidth: 340,
        minHeight: 420,
        frame: false,
        transparent: false,
        alwaysOnTop: true,
        skipTaskbar: false,
        resizable: true,
        backgroundColor: "#14151c",
        title: "AI Songwriter Studio — Pro Tools 2021 Companion",
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          preload: path.join(__dirname, "preload.js"),
        },
      });
      companionWindow.setAlwaysOnTop(true, "floating");
      const query = opts.sessionId ? `?companion=protools&sessionId=${encodeURIComponent(String(opts.sessionId))}` : "?companion=protools";
      await companionWindow.loadURL(`http://${SERVER_HOST}:${SERVER_PORT}/${query}`);
      companionWindow.on("resize", () => {
        if (companionWindow && !companionWindow.isDestroyed()) {
          lastCompanionBounds = companionWindow.getBounds();
        }
      });
      companionWindow.on("move", () => {
        if (companionWindow && !companionWindow.isDestroyed()) {
          lastCompanionBounds = companionWindow.getBounds();
        }
      });
      companionWindow.on("closed", () => {
        companionWindow = null;
      });
      return { ok: true, reused: false, bounds: lastCompanionBounds };
    });
    ipcMain.handle("protools:minimizeCompanion", (_event, opts = {}) => {
      if (companionWindow && !companionWindow.isDestroyed()) {
        const cur = companionWindow.getBounds();
        if (cur.width >= 300 && cur.height >= 360) {
          lastCompanionBounds = cur;
        }
        const wandX = Number.isFinite(Number(opts.x)) ? Math.round(Number(opts.x)) : cur.x + cur.width - 56;
        const wandY = Number.isFinite(Number(opts.y)) ? Math.round(Number(opts.y)) : cur.y + cur.height - 56;
        companionWindow.setMinimumSize(44, 44);
        companionWindow.setBounds({ x: wandX, y: wandY, width: 52, height: 52 });
        return { ok: true, savedBounds: lastCompanionBounds, wandPos: { x: wandX, y: wandY } };
      }
      return { ok: false };
    });
    ipcMain.handle("protools:setCompanionBounds", (_event, bounds = {}) => {
      if (companionWindow && !companionWindow.isDestroyed()) {
        const nb = {
          x: Number.isFinite(Number(bounds.x)) ? Math.round(Number(bounds.x)) : lastCompanionBounds.x,
          y: Number.isFinite(Number(bounds.y)) ? Math.round(Number(bounds.y)) : lastCompanionBounds.y,
          width: Number.isFinite(Number(bounds.width)) ? Math.max(44, Math.round(Number(bounds.width))) : lastCompanionBounds.width,
          height: Number.isFinite(Number(bounds.height)) ? Math.max(44, Math.round(Number(bounds.height))) : lastCompanionBounds.height,
        };
        companionWindow.setBounds(nb);
        if (nb.width >= 340 && nb.height >= 420) lastCompanionBounds = nb;
        return { ok: true, bounds: nb };
      }
      return { ok: false };
    });
    ipcMain.handle("protools:closeCompanion", () => {
      if (companionWindow && !companionWindow.isDestroyed()) {
        companionWindow.close();
        companionWindow = null;
        return { ok: true };
      }
      return { ok: true };
    });
    ipcMain.handle("protools:launchExe", (_event, opts = {}) => {
      return new Promise((resolve) => {
        const payload = JSON.stringify({
          sessionId: opts.sessionId || null,
          ptxPath: opts.ptxPath || null,
          exePath: opts.exePath || null,
        });
        const req = http.request(
          `http://${SERVER_HOST}:${SERVER_PORT}/api/protools/launch`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(payload),
            },
          },
          (res) => {
            let data = "";
            res.on("data", (ch) => { data += ch; });
            res.on("end", () => {
              try { resolve(JSON.parse(data)); } catch { resolve({ ok: res.statusCode === 200 }); }
            });
          }
        );
        req.on("error", (err) => resolve({ ok: false, error: err.message }));
        req.write(payload);
        req.end();
      });
    });
    ipcMain.handle("protools:getIcon", () => {
      return `http://${SERVER_HOST}:${SERVER_PORT}/api/protools/icon`;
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
