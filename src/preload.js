'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// 原生桥：接口命名与 Android 版保持兼容，另加桌面听书 / 媒体控制所需的方法。
// 主进程事件通过 DOM CustomEvent 转发到页面主世界（contextIsolation 下不能直接访问页面的 window.__xxx）。
const native = {
  desktop: true,
  platform: process.platform,

  /* ---- 应用信息 ---- */
  appInfo: () => ipcRenderer.sendSync('app:info'),
  pageReady: () => ipcRenderer.send('app:page-ready'),
  setTheme: (mode) => ipcRenderer.send('app:theme', String(mode || 'light')),
  openUrl: (url) => ipcRenderer.send('app:open-external', String(url || '')),
  // Windows 桌面没有线性马达，震动反馈无意义：保留同名接口为空操作，页面旧代码调用也不会报错
  buzz: () => false,

  /* ---- 剪贴板（Electron 45 的 clipboard API 是异步的，这里返回 Promise） ---- */
  readClip: () => ipcRenderer.invoke('clip:read'),
  writeClip: (text) => ipcRenderer.invoke('clip:write', String(text || '')),

  /* ---- 导出 TXT（分块写入，避免一次性传大字符串） ---- */
  writeStart: (name) => ipcRenderer.sendSync('export:start', String(name || '')),
  writeChunk: (id, text) => ipcRenderer.send('export:chunk', String(id || ''), String(text == null ? '' : text)),
  writeEnd: (id) => ipcRenderer.sendSync('export:end', String(id || '')),

  /* ---- 网页抓取 ---- */
  fetchPage: (reqId, url) => ipcRenderer.send('net:fetch', String(reqId || ''), String(url || '')),

  /* ---- 听书：与 Android 版同名接口 ---- */
  ttsState: () => ipcRenderer.sendSync('tts:state'),
  ttsVoices: () => ipcRenderer.sendSync('tts:voices'),
  ttsEngines: () => ipcRenderer.sendSync('tts:engines'),
  ttsPlay: (itemsJson) => ipcRenderer.send('tts:play', String(itemsJson || '[]')),
  ttsStop: () => ipcRenderer.send('tts:stop'),
  ttsTune: (rate, pitch) => ipcRenderer.sendSync('tts:tune', Number(rate), Number(pitch)),
  ttsSetVoice: (name) => ipcRenderer.send('tts:set-voice', String(name || '')),
  ttsSetEngine: (name) => ipcRenderer.send('tts:set-engine', String(name || '')),
  ttsPreview: (text) => ipcRenderer.send('tts:preview', String(text || '')),
  ttsRefresh: () => ipcRenderer.send('tts:refresh'),
  ttsSettings: () => ipcRenderer.send('app:tts-settings'),

  /* ---- 听书：桌面版新增 ---- */
  ttsConfig: () => ipcRenderer.sendSync('tts:config'),
  ttsPause: () => ipcRenderer.send('tts:pause'),
  ttsResume: () => ipcRenderer.send('tts:resume'),
  ttsAudioEnded: (id) => ipcRenderer.send('tts:audio-ended', String(id || '')),
  ttsAudioError: (id, msg) => ipcRenderer.send('tts:audio-error', String(id || ''), String(msg || ''))
};

contextBridge.exposeInMainWorld('YiyueNative', native);

function forward(name, detail) {
  try { window.dispatchEvent(new CustomEvent(name, { detail })); } catch (e) { /* ignore */ }
}

ipcRenderer.on('net:result', (e, id, payload) => forward('yiyue-net', { id, payload }));
ipcRenderer.on('tts:event', (e, ev, payload) => forward('yiyue-tts', { ev, payload }));
ipcRenderer.on('external:open', (e, info) => forward('yiyue-external-open', info));
ipcRenderer.on('app:command', (e, cmd, arg) => forward('yiyue-command', { cmd, arg }));
