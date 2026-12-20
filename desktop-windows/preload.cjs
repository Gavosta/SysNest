const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sysnestDesktop', {
  isDesktop: true,
  getSettings: () => ipcRenderer.invoke('desktop:get-settings'),
  updateSettings: (patch) => ipcRenderer.invoke('desktop:update-settings', patch),
  hideToTray: () => ipcRenderer.invoke('desktop:hide-to-tray'),
  quitApp: () => ipcRenderer.invoke('desktop:quit'),
  onSettingsChanged: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, nextSettings) => {
      listener(nextSettings);
    };
    ipcRenderer.on('desktop:settings-changed', wrapped);
    return () => {
      ipcRenderer.removeListener('desktop:settings-changed', wrapped);
    };
  },
});
