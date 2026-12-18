'use strict';

// 极简 CDP 驱动：启动真实 Electron 窗口，用 Chrome DevTools Protocol 操作页面并截图。
// 不依赖 Playwright / Puppeteer，只需项目里已有的 ws。
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function httpJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, res => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', d => { s += d; });
      res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(1500, () => { req.destroy(new Error('timeout')); });
  });
}

class App {
  constructor(opts = {}) {
    this.userData = opts.userData || fs.mkdtempSync(path.join(require('os').tmpdir(), 'yiyue-e2e-'));
    this.port = opts.port || 9400 + Math.floor(Math.random() * 400);
    this.args = ['--disable-gpu', '--no-sandbox', ...(opts.args || [])];
    this.extraEnv = opts.env || {};
    this.proc = null;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.console = [];
    this.errors = [];
    this.pageErrors = [];
  }

  async launch() {
    const env = Object.assign({}, process.env, {
      YIYUE_USER_DATA: this.userData,
      YIYUE_DEBUG_PORT: String(this.port)
    }, this.extraEnv || {});
    delete env.ELECTRON_RUN_AS_NODE;
    this.proc = spawn(ELECTRON, [ROOT, ...this.args], {
      cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false
    });
    this.proc.stdout.on('data', d => { this.console.push('[out] ' + d.toString()); });
    this.proc.stderr.on('data', d => { this.console.push('[err] ' + d.toString()); });
    const t0 = Date.now();
    let target = null;
    while (Date.now() - t0 < 25000) {
      try {
        const list = await httpJson('http://127.0.0.1:' + this.port + '/json/list');
        target = list.find(t => t.type === 'page' && /^app:\/\/yiyue/.test(t.url));
        if (target) break;
      } catch (e) { /* not ready */ }
      await sleep(250);
    }
    if (!target) throw new Error('未找到页面调试目标：\n' + this.console.join('').slice(-3000));
    this.ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((resolve, reject) => { this.ws.once('open', resolve); this.ws.once('error', reject); });
    this.ws.on('message', raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id); this.pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails || {};
        this.pageErrors.push((d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception');
      } else if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) {
        const txt = (m.params.args || []).map(a => a.value != null ? String(a.value) : (a.description || a.type)).join(' ');
        this.pageErrors.push('[console.' + m.params.type + '] ' + txt);
      }
    });
    await this.send('Runtime.enable');
    await this.send('Page.enable');
    await this.waitFor('document.readyState === "complete" && !!(window.__yiyue && window.__yiyue.state)', 15000);
    return this;
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 60000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('页面脚本异常：' + ((d.exception && (d.exception.description || d.exception.value)) || d.text));
    }
    return r.result ? r.result.value : undefined;
  }

  async waitFor(expression, timeout = 10000, interval = 150) {
    const t0 = Date.now();
    let last;
    while (Date.now() - t0 < timeout) {
      try { last = await this.eval(expression); if (last) return last; } catch (e) { last = 'ERR:' + e.message; }
      await sleep(interval);
    }
    throw new Error('等待条件超时：' + expression + '\n最后结果：' + JSON.stringify(last));
  }

  async screenshot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }

  async setWindowSize(width, height) {
    // 用页面窗口尺寸无法改真实窗口；通过 Emulation 调整视口以稳定截图
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  }

  async close() {
    // 先尝试正常关闭窗口，让 Chromium 把 localStorage / IndexedDB 落盘（模拟用户点关闭），超时再强杀
    if (this.ws && this.ws.readyState === 1 && this.proc && this.proc.exitCode === null) {
      try { this.send('Runtime.evaluate', { expression: 'window.close()' }).catch(() => {}); } catch (e) { /* ignore */ }
      const t0 = Date.now();
      while (Date.now() - t0 < 3000 && this.proc.exitCode === null) await sleep(100);
    }
    try { if (this.ws) this.ws.close(); } catch (e) { /* ignore */ }
    if (this.proc && this.proc.exitCode === null) {
      try { spawnSync('taskkill', ['/PID', String(this.proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (e) { /* ignore */ }
    }
    await sleep(300);
  }
}

module.exports = { App, sleep, ROOT, ELECTRON };
