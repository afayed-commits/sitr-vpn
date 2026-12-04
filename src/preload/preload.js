'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const listeners = new Map();

ipcRenderer.on('sitr:event', (_event, message) => {
  const set = listeners.get(message.type);
  if (!set) return;
  for (const callback of set) {
    try {
      callback(message.payload);
    } catch (error) {
      console.error('listener failed', error);
    }
  }
});

contextBridge.exposeInMainWorld('sitr', {
  invoke(method, args) {
    return ipcRenderer.invoke('sitr:invoke', { method, args: args || {} });
  },
  on(type, callback) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(callback);
    return () => listeners.get(type)?.delete(callback);
  },
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
});
