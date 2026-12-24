"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("__SONGWRITER_DESKTOP__", true);
contextBridge.exposeInMainWorld("songwriterDesktop", {
  isDesktop: true,
  readClipboardText: () => ipcRenderer.invoke("clipboard:readText"),
  writeClipboardText: (text) => ipcRenderer.invoke("clipboard:writeText", String(text ?? "")),
  protools: {
    openCompanion: (opts) => ipcRenderer.invoke("protools:openCompanion", opts || {}),
    minimizeCompanion: (opts) => ipcRenderer.invoke("protools:minimizeCompanion", opts || {}),
    closeCompanion: () => ipcRenderer.invoke("protools:closeCompanion"),
    setCompanionBounds: (bounds) => ipcRenderer.invoke("protools:setCompanionBounds", bounds || {}),
    launchProTools: (opts) => ipcRenderer.invoke("protools:launchExe", opts || {}),
    getIconDataUrl: () => ipcRenderer.invoke("protools:getIcon"),
  },
});
