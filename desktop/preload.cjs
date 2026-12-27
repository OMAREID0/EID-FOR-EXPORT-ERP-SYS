const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("plantDesktop", {
  info: () => ipcRenderer.invoke("desktop-info"),
  openDataFolder: () => ipcRenderer.invoke("open-data-folder"),
  openBackupsFolder: () => ipcRenderer.invoke("open-backups-folder"),
  chooseFolder: () => ipcRenderer.invoke("choose-folder"),
});
