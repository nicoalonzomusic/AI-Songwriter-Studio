"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("__SONGWRITER_DESKTOP__", true);
contextBridge.exposeInMainWorld("songwriterDesktop", {
  isDesktop: true,
  readClipboardText: () => ipcRenderer.invoke("clipboard:readText"),
  writeClipboardText: (text) => ipcRenderer.invoke("clipboard:writeText", String(text ?? "")),
});
