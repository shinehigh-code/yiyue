'use strict';

const {
  app, BrowserWindow, Menu, ipcMain, protocol, shell, clipboard,
  nativeTheme, screen, globalShortcut, dialog
} = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const { spawn } = require('child_process');
const { TTSEngine } = require('./tts');

const ORIGIN = 'app://yiyue';
const APP_DIR = path.join(__dirname, '..', 'app');
/* 应用图标：Windows 用多尺寸 icon.ico（16~256），任务栏 / 标题栏才能拿到清晰的那一档；
   打包后 ico 被解包到 app.asar.unpacked，保证原生窗口能直接读到 */
const ICON_PATH = (function(){
  const base = path.join(__dirname, '..', 'build');
  const ico = path.join(base, 'icon.ico').replace('app.asar', 'app.asar.unpacked');
  if (process.platform === 'win32' && fs.existsSync(ico)) return ico;
  return path.join(base, 'icon.png');
})();
const IS_DEV = process.argv.includes('--dev') || !app.isPackaged;

if (process.env.YIYUE_USER_DATA) {
  app.setPath('userData', process.env.YIYUE_USER_DATA);
}
if (process.env.YIYUE_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', String(process.env.YIYUE_DEBUG_PORT));
}
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.setAppUserModelId('com.yiyue.reader.windows');

// 自定义标准安全协议：给页面一个稳定的 origin（app://yiyue），IndexedDB / localStorage 才能长期保存
protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
}]);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.mp3': 'audio/mpeg', '.wav': 'audio/wav'
};

let win = null;
let tts = null;
let pageReady = false;
let pendingFiles = [];
let delivering = false;
const importedFiles = new Map(); // token -> {name, buffer}
const writers = new Map();
let lastWindowState = null;

/* ============================================================
   单实例 / 文件关联打开
   ============================================================ */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (event, argv, workingDirectory) => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    queueFiles(collectFileArgs(argv, workingDirectory));
  });

  app.whenReady().then(onReady).catch(err => {
    console.error('[yiyue] startup failed', err);
  });
}

function collectFileArgs(argv, cwd) {
  const out = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (!a || a.startsWith('-')) continue;
    let p;
    try { p = path.resolve(cwd || process.cwd(), a); } catch (e) { continue; }
    try {
      const st = fs.statSync(p);
      if (st.isFile()) out.push(p);
    } catch (e) { /* 不是文件参数 */ }
  }
  return out;
}

function queueFiles(paths) {
  if (!paths || !paths.length) return;
  for (const p of paths) pendingFiles.push({ path: p, name: path.basename(p) });
  deliverPendingFiles();
}

async function deliverPendingFiles() {
  if (delivering || !pageReady || !win || win.isDestroyed() || !pendingFiles.length) return;
  delivering = true;
  try {
    while (pendingFiles.length && win && !win.isDestroyed() && pageReady) {
      const f = pendingFiles.shift();
      let buffer;
      try { buffer = await fsp.readFile(f.path); } catch (e) {
        dialog.showMessageBox(win, { type: 'warning', title: '亿阅', message: '无法读取文件', detail: f.path + '\n' + e.message });
        continue;
      }
      const token = crypto.randomUUID();
      importedFiles.set(token, { name: f.name, buffer });
      setTimeout(() => importedFiles.delete(token), 120000);
      if (!win || win.isDestroyed() || !pageReady) { pendingFiles.unshift(f); break; }
      win.webContents.send('external:open', { name: f.name, url: ORIGIN + '/__import/' + token });
      await new Promise(r => setTimeout(r, 260));
    }
  } finally {
    delivering = false;
  }
}

/* ============================================================
   协议：app://yiyue/*
   ============================================================ */
function registerAppProtocol() {
  protocol.handle('app', async request => {
    try {
      const u = new URL(request.url);
      if (u.host !== 'yiyue') return new Response('Not Found', { status: 404 });
      let pathname = decodeURIComponent(u.pathname || '/');
      if (pathname === '/' || pathname === '') pathname = '/index.html';
      if (pathname.startsWith('/__import/')) {
        const token = pathname.slice('/__import/'.length);
        const rec = importedFiles.get(token);
        if (!rec) return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
        importedFiles.delete(token);
        return new Response(rec.buffer, {
          status: 200,
          headers: { 'Content-Type': MIME[path.extname(rec.name).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' }
        });
      }
      const rel = pathname.replace(/^\/+/, '');
      const file = path.resolve(APP_DIR, rel);
      const root = path.resolve(APP_DIR);
      if (file !== root && !file.startsWith(root + path.sep)) return new Response('Forbidden', { status: 403 });
      const data = await fsp.readFile(file);
      return new Response(data, {
        status: 200,
        headers: {
          'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-store'
        }
      });
    } catch (e) {
      return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  });
}

/* ============================================================
   窗口状态 / 主窗口
   ============================================================ */
function stateFile() { return path.join(app.getPath('userData'), 'window-state.json'); }

function loadWindowState() {
  const def = { width: 1180, height: 820, x: undefined, y: undefined, maximized: false };
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    const w = Math.max(860, Math.min(6000, Number(s.width) || def.width));
    const h = Math.max(600, Math.min(4000, Number(s.height) || def.height));
    const out = { width: w, height: h, maximized: !!s.maximized, x: undefined, y: undefined };
    if (Number.isFinite(s.x) && Number.isFinite(s.y)) {
      const b = { x: Math.round(s.x), y: Math.round(s.y), width: w, height: h };
      const displays = screen.getAllDisplays();
      const visible = displays.some(d => {
        const a = d.workArea;
        return b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y >= a.y - 20 && b.y < a.y + a.height - 80;
      });
      if (visible) { out.x = b.x; out.y = b.y; }
    }
    return out;
  } catch (e) { return def; }
}

function saveWindowState() {
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  try {
    const st = Object.assign({}, lastWindowState || {});
    st.maximized = win.isMaximized();
    if (!st.maximized && !win.isFullScreen()) {
      const b = win.getBounds();
      st.x = b.x; st.y = b.y; st.width = b.width; st.height = b.height;
    }
    lastWindowState = st;
    fs.writeFileSync(stateFile(), JSON.stringify(st));
  } catch (e) { /* 忽略持久化失败 */ }
}

function createWindow() {
  const st = loadWindowState();
  lastWindowState = Object.assign({}, st);
  win = new BrowserWindow({
    width: st.width, height: st.height, x: st.x, y: st.y,
    minWidth: 860, minHeight: 600,
    show: false,
    title: '亿阅',
    icon: ICON_PATH,
    backgroundColor: '#F4F5F6',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      spellcheck: false,
      /* 默认允许后台节流：窗口隐藏/最小化时降低渲染进程占用；听书播放期间由 TTS 动态关闭节流 */
      backgroundThrottling: true,
      autoplayPolicy: 'no-user-gesture-required'
    }
  });
  try { win.setMenuBarVisibility(false); } catch (e) { /* ignore */ }
  if (st.maximized) win.maximize();

  win.once('ready-to-show', () => { if (win && !win.isDestroyed()) win.show(); });
  win.on('resize', debounce(saveWindowState, 350));
  win.on('move', debounce(saveWindowState, 350));
  win.on('close', saveWindowState);

  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url || !url.startsWith(ORIGIN)) {
      e.preventDefault();
      openExternalSafe(url);
    }
  });
  win.webContents.on('render-process-gone', (e, details) => {
    console.error('[yiyue] renderer gone:', details && details.reason);
  });

  win.on('closed', () => {
    win = null;
    pageReady = false;
    unregisterMediaKeys();
    writers.clear();
  });

  win.loadURL(ORIGIN + '/index.html');
}

function debounce(fn, ms) {
  let t = null;
  return function () { clearTimeout(t); t = setTimeout(fn, ms); };
}

function openExternalSafe(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') shell.openExternal(u.href);
  } catch (e) { /* 非法链接忽略 */ }
}

/* ============================================================
   主进程菜单
   ============================================================ */
function sendCommand(cmd, arg) {
  if (win && !win.isDestroyed()) win.webContents.send('app:command', cmd, arg == null ? '' : String(arg));
}

function showShortcuts() {
  const text = [
    '文件：Ctrl+O 导入本地文件 · Ctrl+U 从网址导入 · Ctrl+E 导出 TXT',
    '阅读：← / → / PageUp / PageDown 翻页 · 空格 下一页 · Esc 返回',
    '字体：Ctrl+= 放大 · Ctrl+- 缩小 · Ctrl+0 重置',
    '选择：鼠标拖拽选中文字 · Ctrl+C 复制 · Ctrl+A 逐步全选（词→段→章→全书）',
    '听书：Ctrl+Shift+空格 播放/暂停 · Ctrl+Shift+← / → 上一句 / 下一句',
    '　　　Ctrl+Shift+↑ / ↓ 语速快 / 慢 · 键盘媒体键 播放/暂停、上/下一句',
    '窗口：F11 全屏 · Alt+← 返回书架'
  ].join('\n');
  dialog.showMessageBox(win, { type: 'info', title: '亿阅 · 快捷键', message: '键盘与鼠标快捷键', detail: text, buttons: ['知道了'] });
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '导入本地文件…', accelerator: 'CmdOrCtrl+O', click: () => sendCommand('import-files') },
        { label: '从网址导入…', accelerator: 'CmdOrCtrl+U', click: () => sendCommand('import-url') },
        { label: '导出当前书为 TXT…', accelerator: 'CmdOrCtrl+E', click: () => sendCommand('export-txt') },
        { type: 'separator' },
        { label: '退出', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { label: '复制', accelerator: 'CmdOrCtrl+C', click: () => sendCommand('copy') },
        { label: '粘贴', accelerator: 'CmdOrCtrl+V', click: () => { if (win) win.webContents.paste(); } },
        { label: '全选（词→段→章→全书）', accelerator: 'CmdOrCtrl+A', click: () => sendCommand('select-all') },
        { type: 'separator' },
        { label: '搜索书内文字', accelerator: 'CmdOrCtrl+F', click: () => sendCommand('search') }
      ]
    },
    {
      label: '视图',
      submenu: [
        { label: '放大字号', accelerator: 'CmdOrCtrl+=', click: () => sendCommand('font-up') },
        { label: '缩小字号', accelerator: 'CmdOrCtrl+-', click: () => sendCommand('font-down') },
        { label: '重置字号', accelerator: 'CmdOrCtrl+0', click: () => sendCommand('font-reset') },
        { label: '切换浅色 / 深色', click: () => sendCommand('toggle-theme') },
        { type: 'separator' },
        { label: '全屏', accelerator: 'F11', click: () => { if (win) win.setFullScreen(!win.isFullScreen()); } },
        { label: '返回书架', accelerator: 'Alt+Left', click: () => sendCommand('back') },
        { type: 'separator' },
        { label: '重新加载', role: 'reload' },
        { label: '开发者工具', accelerator: 'CmdOrCtrl+Shift+I', visible: IS_DEV || process.argv.includes('--devtools'), click: () => { if (win) win.webContents.toggleDevTools(); } }
      ]
    },
    {
      label: '听书',
      submenu: [
        { label: '播放 / 暂停', accelerator: 'CmdOrCtrl+Shift+Space', click: () => sendCommand('tts-toggle') },
        { label: '上一句', accelerator: 'CmdOrCtrl+Shift+Left', click: () => sendCommand('tts-prev') },
        { label: '下一句', accelerator: 'CmdOrCtrl+Shift+Right', click: () => sendCommand('tts-next') },
        { type: 'separator' },
        { label: '语速加快', accelerator: 'CmdOrCtrl+Shift+Up', click: () => sendCommand('tts-rate-up') },
        { label: '语速减慢', accelerator: 'CmdOrCtrl+Shift+Down', click: () => sendCommand('tts-rate-down') },
        { type: 'separator' },
        { label: '音色与定时…', click: () => sendCommand('tts-sheet') }
      ]
    },
    {
      label: '帮助',
      submenu: [
        { label: '使用说明', click: () => sendCommand('open-guide') },
        { label: '快捷键', accelerator: 'F1', click: showShortcuts },
        { type: 'separator' },
        {
          label: '关于亿阅',
          click: () => dialog.showMessageBox(win, {
            type: 'info', title: '关于亿阅', message: '亿阅 ' + app.getVersion() + ' · Windows 桌面版',
            detail: '纯本地多格式阅读器。\n\n· 本地解析 TXT / Markdown / DOCX / EPUB / RTF / HTML 等格式\n· 无痕阅读与私密空间，书存在本机、不上传\n· 简繁即时转换，原文始终保留\n· 双引擎听书：微软 Edge 神经语音（在线）+ Windows 本地语音（离线）\n\n版本：' + app.getVersion() + '（Electron ' + process.versions.electron + ' · Chromium ' + process.versions.chrome + '）\n数据目录：' + app.getPath('userData') + '\nCopyright © 2026 亿阅 · MIT 许可',
            buttons: ['好']
          })
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ============================================================
   媒体键：仅在听书进行中接管
   ============================================================ */
let mediaKeysOn = false;
function registerMediaKeys() {
  if (mediaKeysOn) return;
  mediaKeysOn = true;
  const map = {
    MediaPlayPause: 'tts-toggle',
    MediaNextTrack: 'tts-next',
    MediaPreviousTrack: 'tts-prev',
    MediaStop: 'tts-exit'
  };
  for (const k of Object.keys(map)) {
    try { globalShortcut.register(k, () => sendCommand(map[k])); } catch (e) { /* 系统占用则跳过 */ }
  }
}
function unregisterMediaKeys() {
  if (!mediaKeysOn) return;
  mediaKeysOn = false;
  for (const k of ['MediaPlayPause', 'MediaNextTrack', 'MediaPreviousTrack', 'MediaStop']) {
    try { globalShortcut.unregister(k); } catch (e) { /* ignore */ }
  }
}

/* ============================================================
   剪贴板 / 文件导出
   ============================================================ */
function sanitizeName(n) {
  let s = String(n || '').replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!s) s = '亿阅导出';
  if (!/\.txt$/i.test(s)) s += '.txt';
  const base = s.slice(0, -4);
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)) s = '_' + s;
  if (s.length > 84) s = s.slice(0, 80) + '.txt';
  return s;
}

function uniquePath(dir, name) {
  let p = path.join(dir, name);
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 2; i < 1000; i++) {
    p = path.join(dir, base + ' (' + i + ')' + ext);
    if (!fs.existsSync(p)) return p;
  }
  return path.join(dir, base + '-' + Date.now() + ext);
}

function registerIpc() {
  /* ---- 导出（分块，同步返回，和 Android 版接口一致） ---- */
  ipcMain.on('export:start', (e, name) => {
    const id = 'w' + Date.now() + '_' + writers.size;
    writers.set(id, { name: sanitizeName(name), chunks: [] });
    e.returnValue = id;
  });
  ipcMain.on('export:chunk', (e, id, text) => {
    const w = writers.get(id);
    if (w && text != null) w.chunks.push(String(text));
  });
  ipcMain.on('export:end', (e, id) => {
    const w = writers.get(id);
    writers.delete(id);
    if (!w) { e.returnValue = 'err|没有内容'; return; }
    try {
      /* YIYUE_DOWNLOAD_DIR 仅用于测试时改写导出目录，正常运行时仍是系统「下载」文件夹 */
      const dir = path.join(process.env.YIYUE_DOWNLOAD_DIR || app.getPath('downloads'), '亿阅');
      fs.mkdirSync(dir, { recursive: true });
      const target = uniquePath(dir, w.name);
      fs.writeFileSync(target, w.chunks.join(''), 'utf8');
      e.returnValue = 'ok|' + target;
    } catch (err) {
      e.returnValue = 'err|' + (err && err.message ? err.message : '写入失败');
    }
  });

  /* ---- 剪贴板 ----
     Electron 45 起 clipboard.readText() / writeText() 都是异步的（返回 Promise），
     同步 IPC 的 returnValue 无法克隆 Promise，会抛 "An object could not be cloned"，
     因此这里改用 ipcMain.handle + ipcRenderer.invoke。 */
  ipcMain.handle('clip:read', async () => {
    try {
      const t = await clipboard.readText();
      return String(t == null ? '' : t).slice(0, 4000);
    } catch (err) { return ''; }
  });
  ipcMain.handle('clip:write', async (e, text) => {
    try { await clipboard.writeText(String(text || '')); return true; } catch (err) { return false; }
  });

  /* ---- 页面状态 / 主题 ---- */
  ipcMain.on('app:page-ready', () => {
    pageReady = true;
    deliverPendingFiles();
  });
  ipcMain.on('app:theme', (e, mode) => {
    const dark = mode === 'dark';
    nativeTheme.themeSource = dark ? 'dark' : 'light';
    if (win && !win.isDestroyed()) win.setBackgroundColor(dark ? '#0D0F11' : '#F4F5F6');
  });
  ipcMain.on('app:open-external', (e, url) => openExternalSafe(url));
  ipcMain.on('app:tts-settings', () => {
    shell.openExternal('ms-settings:speech').catch(() => {
      try { spawn('control.exe', ['/name', 'Microsoft.Speech'], { detached: true, stdio: 'ignore' }).unref(); } catch (err) { /* ignore */ }
    });
  });
  ipcMain.on('app:info', e => {
    e.returnValue = { version: app.getVersion(), packaged: app.isPackaged, platform: process.platform };
  });

  /* ---- 网页抓取（带 SSRF 防护） ---- */
  ipcMain.on('net:fetch', (e, reqId, url) => {
    fetchForPage(String(url || '')).then(
      payload => sendNetResult(reqId, payload),
      err => sendNetResult(reqId, { ok: false, error: (err && err.message) || '抓取失败' })
    );
  });

  /* ---- 听书 ---- */
  ipcMain.on('tts:state', e => { e.returnValue = tts ? tts.state() : 'fail|听书引擎未初始化'; });
  ipcMain.on('tts:voices', e => {
    e.returnValue = JSON.stringify(tts ? tts.voices() : []);
    /* 音色面板打开时才按需拉起本地语音子进程，加载完成后通过 voices 事件刷新列表 */
    if (tts) { try { tts.ensureSapiLoaded(); } catch (err) { /* ignore */ } }
  });
  ipcMain.on('tts:engines', e => { e.returnValue = JSON.stringify(tts ? tts.engines() : []); });
  ipcMain.on('tts:config', e => { e.returnValue = JSON.stringify(tts ? tts.getConfig() : {}); });
  ipcMain.on('tts:play', (e, itemsJson) => { if (tts) tts.play(itemsJson); });
  ipcMain.on('tts:stop', () => { if (tts) tts.stop(); });
  ipcMain.on('tts:pause', () => { if (tts) tts.pause(); });
  ipcMain.on('tts:resume', () => { if (tts) tts.resume(); });
  ipcMain.on('tts:tune', (e, rate, pitch) => { e.returnValue = tts ? tts.tune(rate, pitch) : ''; });
  ipcMain.on('tts:set-voice', (e, name) => { if (tts) tts.setVoice(name); });
  ipcMain.on('tts:set-engine', (e, name) => { if (tts) tts.setEngine(name); });
  ipcMain.on('tts:preview', (e, text) => { if (tts) tts.preview(text); });
  ipcMain.on('tts:refresh', e => { if (tts) tts.refresh().then(c => { if (!e.sender.isDestroyed()) e.sender.send('tts:event', 'refreshed', JSON.stringify(c)); }); });
  ipcMain.on('tts:audio-ended', (e, id) => { if (tts) tts.onAudioEnded(String(id || '')); });
  ipcMain.on('tts:audio-error', (e, id, msg) => { if (tts) tts.onAudioError(String(id || ''), msg); });
}

function sendNetResult(reqId, payload) {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('net:result', reqId, JSON.stringify(payload));
}

/* ============================================================
   网页抓取：只放行公网 http/https，拦截内网 / 回环 / 链路本地地址
   ============================================================ */
const FETCH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const MAX_HTML = 8 * 1024 * 1024;

function isPrivateAddress(addr) {
  let ip = String(addr || '').trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const zone = ip.indexOf('%');
  if (zone >= 0) ip = ip.slice(0, zone);
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    if (p.length !== 4 || p.some(x => !Number.isInteger(x) || x < 0 || x > 255)) return true;
    const [a, b] = p;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;      // CGNAT 100.64/10
    if (a === 169 && b === 254) return true;                // 链路本地
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0) return true;                  // 192.0.0/24 保留 / 192.0.2/24 文档
    if (a === 198 && (b === 18 || b === 19)) return true;   // 基准测试网
    if (a === 198 && b === 51) return true;
    if (a === 203 && b === 0) return true;
    if (a >= 224) return true;                              // 组播 + 保留
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (/^f[cd]/.test(ip)) return true;                     // fc00::/7 唯一本地
    if (/^fe[89ab]/.test(ip)) return true;                  // fe80::/10 链路本地
    if (/^ff/.test(ip)) return true;                        // 组播
    if (ip.startsWith('64:ff9b:') || ip.startsWith('2001:db8:')) return true;
    return false;
  }
  return true;
}

async function validateFetchUrl(s) {
  let u;
  try { u = new URL(s); } catch (e) { throw new Error('网址格式不正确'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只支持 http / https');
  let host = u.hostname;
  if (!host) throw new Error('网址不完整');
  host = host.replace(/^\[|\]$/g, '');
  if (/^localhost$/i.test(host) || /\.localhost$/i.test(host) || /\.local$/i.test(host) || /\.internal$/i.test(host)) {
    throw new Error('不允许访问内网地址');
  }
  let addrs;
  if (net.isIP(host)) addrs = [{ address: host, family: net.isIP(host) }];
  else {
    try { addrs = await dns.promises.lookup(host, { all: true, verbatim: true }); }
    catch (e) { throw new Error('无法解析网址域名'); }
  }
  if (!addrs || !addrs.length) throw new Error('无法解析网址域名');
  for (const a of addrs) {
    if (isPrivateAddress(a.address)) throw new Error('不允许访问内网地址');
  }
  return u;
}

function cleanCharset(cs) {
  if (!cs) return null;
  let s = String(cs).trim().toLowerCase().replace(/^["']|["']$/g, '');
  if (s === 'gb2312' || s === 'gbk' || s === 'gb_2312-80' || s === 'x-gbk' || s === 'gb18030' || s === 'chinese') {
    try { new TextDecoder('gb18030'); return 'gb18030'; } catch (e) { return null; }
  }
  if (s === 'utf8' || s === 'utf-8') return 'utf-8';
  try { new TextDecoder(s); return s; } catch (e) { return null; }
}

function detectCharset(contentType, data) {
  if (data && data.length >= 3 && data[0] === 0xEF && data[1] === 0xBB && data[2] === 0xBF) return 'utf-8';
  if (data && data.length >= 2 && data[0] === 0xFF && data[1] === 0xFE) return 'utf-16le';
  if (data && data.length >= 2 && data[0] === 0xFE && data[1] === 0xFF) return 'utf-16be';
  let cs = null;
  if (contentType) {
    const m = /charset\s*=\s*["']?([\w\-]+)/i.exec(contentType);
    if (m) cs = cleanCharset(m[1]);
  }
  if (!cs) {
    const head = Buffer.from(data.slice(0, 4096)).toString('latin1');
    const m = /<meta[^>]+charset\s*=\s*["']?\s*([\w\-]+)/i.exec(head) || /<\?xml[^>]+encoding\s*=\s*["']([\w\-]+)/i.exec(head);
    if (m) cs = cleanCharset(m[1]);
  }
  if (cs) return cs;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return 'utf-8';
  } catch (e) {
    return 'gb18030';
  }
}

async function fetchForPage(urlStr) {
  let cur = await validateFetchUrl(urlStr);
  for (let hop = 0; hop < 5; hop++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    let res;
    try {
      res = await fetch(cur.href, {
        redirect: 'manual',
        signal: ctrl.signal,
        headers: {
          'User-Agent': FETCH_UA,
          'Accept': 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9'
        }
      });
    } catch (e) {
      clearTimeout(timer);
      if (e && e.name === 'AbortError') throw new Error('请求超时');
      throw new Error('网络请求失败，请检查网络连接');
    }
    const status = res.status;
    if ([301, 302, 303, 307, 308].includes(status)) {
      const loc = res.headers.get('location');
      try { if (res.body) await res.body.cancel(); } catch (e) { /* ignore */ }
      clearTimeout(timer);
      if (!loc) throw new Error('重定向地址缺失');
      cur = await validateFetchUrl(new URL(loc, cur).href);
      continue;
    }
    if (status >= 400) {
      try { if (res.body) await res.body.cancel(); } catch (e) { /* ignore */ }
      clearTimeout(timer);
      throw new Error('HTTP ' + status + (status === 403 ? '（站点拒绝访问）' : ''));
    }
    let data;
    try {
      const ctype = res.headers.get('content-type') || '';
      const reader = res.body && res.body.getReader ? res.body.getReader() : null;
      if (!reader) { data = Buffer.from(await res.arrayBuffer()); }
      else {
        const chunks = [];
        let total = 0;
        while (true) {
          const r = await reader.read();
          if (r.done) break;
          const c = Buffer.from(r.value);
          total += c.length;
          if (total > MAX_HTML) {
            chunks.push(c.subarray(0, Math.max(0, c.length - (total - MAX_HTML))));
            try { await reader.cancel(); } catch (e) { /* ignore */ }
            break;
          }
          chunks.push(c);
        }
        data = Buffer.concat(chunks);
      }
      clearTimeout(timer);
      const charset = detectCharset(ctype, data);
      let html;
      try { html = new TextDecoder(charset).decode(data); }
      catch (e) { html = new TextDecoder('utf-8').decode(data); }
      return { ok: true, url: cur.href, charset, html };
    } catch (e) {
      clearTimeout(timer);
      if (e && e.name === 'AbortError') throw new Error('读取网页超时');
      throw new Error('读取网页失败：' + ((e && e.message) || e));
    }
  }
  throw new Error('重定向次数过多');
}

/* ============================================================
   启动
   ============================================================ */
async function onReady() {
  registerAppProtocol();
  registerIpc();
  buildMenu();

  tts = new TTSEngine({
    userDataDir: app.getPath('userData'),
    send: (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); },
    log: (...a) => { if (IS_DEV) console.log('[tts]', ...a); },
    onActiveChange: active => {
      if (active) registerMediaKeys(); else unregisterMediaKeys();
      /* 听书播放时暂停后台节流，停下后恢复，避免最小化时白耗 CPU */
      try { if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(!active); } catch (e) { /* ignore */ }
    }
  });
  tts.init().catch(err => console.error('[tts] init failed', err));

  createWindow();

  const initialFiles = collectFileArgs(process.argv, process.cwd());
  queueFiles(initialFiles);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

app.on('window-all-closed', () => {
  unregisterMediaKeys();
  if (tts) { try { tts.dispose(); } catch (e) { /* ignore */ } tts = null; }
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  unregisterMediaKeys();
  if (tts) { try { tts.dispose(); } catch (e) { /* ignore */ } }
});

// 供测试脚本在特殊情况下直接调用（不影响正常使用）
module.exports = { isPrivateAddress, detectCharset, validateFetchUrl };
