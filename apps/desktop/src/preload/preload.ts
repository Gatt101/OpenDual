import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { channels, type DesktopApi } from "../shared/bridge.ts";

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handle = (_event: IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handle);
  return () => { ipcRenderer.removeListener(channel, handle); };
}

const api: DesktopApi = {
  list: () => ipcRenderer.invoke(channels.list),
  create: (title) => ipcRenderer.invoke(channels.create, title),
  conversation: (id) => ipcRenderer.invoke(channels.conversation, id),
  send: (id, text) => ipcRenderer.invoke(channels.send, id, text),
  stop: (id) => ipcRenderer.invoke(channels.stop, id),
  decide: (id, decision) => ipcRenderer.invoke(channels.decide, id, decision),
  openLink: (url) => ipcRenderer.invoke(channels.openLink, url),
  workspace: () => ipcRenderer.invoke(channels.workspace),
  setWorkspaceAccess: (mode) => ipcRenderer.invoke(channels.setWorkspaceAccess, mode),
  openWorkspace: () => ipcRenderer.invoke(channels.openWorkspace),
  settings: () => ipcRenderer.invoke(channels.settings),
  credential: (provider, baseUrl) => ipcRenderer.invoke(channels.credential, provider, baseUrl),
  models: (provider, baseUrl) => ipcRenderer.invoke(channels.models, provider, baseUrl),
  codexStatus: () => ipcRenderer.invoke(channels.codexStatus),
  saveSettings: (value) => ipcRenderer.invoke(channels.saveSettings, value),
  saveKey: (provider, value, baseUrl) => ipcRenderer.invoke(channels.saveKey, provider, value, baseUrl),
  watch: (id) => ipcRenderer.invoke(channels.watch, id),
  phone: () => ipcRenderer.invoke(channels.phone),
  setPhone: (enabled) => ipcRenderer.invoke(channels.setPhone, enabled),
  pairPhone: () => ipcRenderer.invoke(channels.pairPhone),
  revokePhone: (deviceId) => ipcRenderer.invoke(channels.revokePhone, deviceId),
  cancelPairing: (deviceId) => ipcRenderer.invoke(channels.cancelPairing, deviceId),
  onEvent: (listener) => subscribe(channels.event, listener),
  onStatus: (listener) => subscribe(channels.status, listener),
  ready: () => ipcRenderer.send(channels.ready),
};
contextBridge.exposeInMainWorld("openDual", api);
