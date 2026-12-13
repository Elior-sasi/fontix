const { contextBridge, ipcRenderer, webUtils } = require('electron');

async function call(name, ...args) {
  const r = await ipcRenderer.invoke(name, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

contextBridge.exposeInMainWorld('fontix', {
  call,
  on: (channel, fn) => {
    const allowed = ['state-changed', 'toast', 'index-progress', 'quick-open', 'select-font', 'browser-go', 'detect-site', 'remote-identify'];
    if (!allowed.includes(channel)) return () => {};
    const h = (_e, payload) => fn(payload);
    ipcRenderer.on(channel, h);
    return () => ipcRenderer.removeListener(channel, h);
  },
  pathForFile: (file) => (webUtils && webUtils.getPathForFile ? webUtils.getPathForFile(file) : file.path)
});
