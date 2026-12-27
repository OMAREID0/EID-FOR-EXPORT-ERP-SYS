const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("plantDesktop", {
  openDataFolder: () => ipcRenderer.invoke("open-data-folder"),
  openBackupsFolder: () => ipcRenderer.invoke("open-backups-folder"),
  chooseFolder: () => ipcRenderer.invoke("choose-folder"),
  confirm: (question, yes, no) => ipcRenderer.sendSync("confirm", question, yes, no),
});
