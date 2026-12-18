'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const readline = require('readline');
const { spawn } = require('child_process');
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
const { edgeVoices, sapiVoiceMeta, EDGE_DEFAULT_VOICE, EDGE_VOICES } = require('./tts-voices');

const EDGE_IDS = new Set(EDGE_VOICES.map(v => v.id));

function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function escapeXml(s) {
  return String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function friendlyError(err, engine) {
  const raw = String((err && err.message) || err || '未知错误');
  if (/EDGE_TIMEOUT|synthesis timed out|timeout/i.test(raw)) {
    return '在线语音合成超时，请检查网络，或在「音色」中改用本地离线语音';
  }
  if (/AUDIO_RENDERER_ERROR|audio render error|音频输出/i.test(raw)) {
    return '无法播放语音，请检查系统默认音频输出设备';
  }
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed|EAI_AGAIN|network|socket|403|401|1006/i.test(raw)) {
    return '在线语音连接失败，请检查网络，或在「音色」中改用本地离线语音';
  }
  if (engine === 'sapi') return '本地语音合成失败：' + raw.slice(0, 120);
  return '语音合成失败：' + raw.slice(0, 120);
}

/* ============================================================
   合成缓存：按 引擎|音色|语速|文本 的哈希落盘，重听 / 重播 / 跳回都秒开
   ============================================================ */
class TTSCache {
  constructor(dir, maxBytes) {
    this.dir = dir;
    this.maxBytes = Number(maxBytes) || 320 * 1024 * 1024;
    this.bytes = 0;
    this.ready = false;
    this._pruning = null;
  }
  async init() {
    await fsp.mkdir(this.dir, { recursive: true }).catch(() => {});
    await this._scan();
    this.ready = true;
    if (this.bytes > this.maxBytes) this._prune().catch(() => {});
  }
  async _scan() {
    let total = 0;
    try {
      const names = await fsp.readdir(this.dir);
      for (const n of names) {
        if (!/\.(mp3|wav)$/i.test(n)) continue;
        try {
          const st = await fsp.stat(path.join(this.dir, n));
          if (st.isFile()) total += st.size;
        } catch (e) { /* 文件可能刚被清理 */ }
      }
    } catch (e) { /* 目录不存在 */ }
    this.bytes = total;
  }
  _file(key, ext) { return path.join(this.dir, key + '.' + ext); }
  async get(key, ext) {
    const file = this._file(key, ext);
    try {
      const st = await fsp.stat(file);
      if (!st.isFile() || st.size < 64) return null;
      const buf = await fsp.readFile(file);
      const now = new Date();
      fsp.utimes(file, now, now).catch(() => {});
      return buf;
    } catch (e) { return null; }
  }
  async set(key, ext, buffer) {
    if (!buffer || !buffer.length) return;
    await fsp.mkdir(this.dir, { recursive: true }).catch(() => {});
    const file = this._file(key, ext);
    const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    try {
      await fsp.writeFile(tmp, buffer);
      await fsp.rename(tmp, file);
      this.bytes += buffer.length;
    } catch (e) {
      fsp.rm(tmp, { force: true }).catch(() => {});
      return;
    }
    if (this.bytes > this.maxBytes && !this._pruning) {
      this._pruning = this._prune().catch(() => {}).finally(() => { this._pruning = null; });
    }
  }
  async _prune() {
    let names;
    try { names = await fsp.readdir(this.dir); } catch (e) { return; }
    const items = [];
    for (const n of names) {
      if (!/\.(mp3|wav)$/i.test(n)) continue;
      try {
        const st = await fsp.stat(path.join(this.dir, n));
        if (st.isFile()) items.push({ n, size: st.size, t: st.mtimeMs });
      } catch (e) { /* ignore */ }
    }
    items.sort((a, b) => a.t - b.t);
    let total = items.reduce((s, x) => s + x.size, 0);
    const target = Math.floor(this.maxBytes * 0.85);
    for (const it of items) {
      if (total <= target) break;
      try {
        await fsp.unlink(path.join(this.dir, it.n));
        total -= it.size;
      } catch (e) { /* ignore */ }
    }
    this.bytes = total;
  }
  async clear() {
    try {
      const names = await fsp.readdir(this.dir);
      await Promise.all(names.filter(n => /\.(mp3|wav|tmp)$/i.test(n)).map(n => fsp.unlink(path.join(this.dir, n)).catch(() => {})));
    } catch (e) { /* ignore */ }
    this.bytes = 0;
  }
}

/* ============================================================
   Windows 本地语音：常驻 PowerShell 进程调用 System.Speech，
   逐句渲染为 16kHz 单声道 WAV（和在线语音走同一套播放管线）
   ============================================================ */
class SapiWorker {
  constructor(scriptPath, log) {
    this.scriptPath = scriptPath;
    this.log = log || (() => {});
    this.proc = null;
    this.rl = null;
    this.alive = false;
    this.pending = new Map();
    this.seq = 0;
    this.readyResolved = false;
    this.readyPromise = null;
    this._resolveReady = null;
    this._rejectReady = null;
    this.disposed = false;
  }
  ensureStarted() {
    if (this.alive) return;
    if (this.disposed) throw new Error('本地语音已释放');
    this.alive = true;
    this.readyResolved = false;
    this.readyPromise = new Promise((resolve, reject) => {
      this._resolveReady = resolve;
      this._rejectReady = reject;
    });
    // 没有人等待时不要让 rejection 变成未处理异常
    this.readyPromise.catch(() => {});
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath];
    let proc;
    try {
      proc = spawn('powershell.exe', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      this.alive = false;
      this._rejectReady && this._rejectReady(e);
      throw e;
    }
    this.proc = proc;
    let stderrBuf = '';
    proc.stderr.on('data', d => { stderrBuf = (stderrBuf + d.toString()).slice(-1200); });
    proc.on('error', err => {
      this.log('[sapi] spawn error: ' + err.message);
      this._onExit(proc, new Error('无法启动 Windows 本地语音：' + err.message));
    });
    proc.on('exit', (code) => {
      const tail = stderrBuf.trim();
      this._onExit(proc, new Error('Windows 本地语音进程已退出' + (tail ? '：' + tail.slice(0, 160) : '')));
    });
    this.rl = readline.createInterface({ input: proc.stdout });
    this.rl.on('line', line => this._onLine(line, proc));
  }
  _onExit(proc, err) {
    if (this.proc !== proc) return;
    this.alive = false;
    this.proc = null;
    this.rl = null;
    if (!this.readyResolved) {
      this.readyResolved = true;
      try { this._rejectReady && this._rejectReady(err); } catch (e) { /* ignore */ }
    }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      try { p.reject(err); } catch (e) { /* ignore */ }
    }
    this.pending.clear();
  }
  _onLine(line, proc) {
    if (this.proc !== proc) return;
    let o;
    try { o = JSON.parse(line); } catch (e) { return; }
    if (o.ev === 'ready') {
      if (!this.readyResolved) { this.readyResolved = true; this._resolveReady && this._resolveReady(); }
      return;
    }
    if (o.ev === 'fatal') {
      if (!this.readyResolved) {
        this.readyResolved = true;
        this._rejectReady && this._rejectReady(new Error(o.msg || '本地语音不可用'));
      }
      return;
    }
    const p = this.pending.get(o.id);
    if (!p) return;
    this.pending.delete(o.id);
    clearTimeout(p.timer);
    if (o.ev === 'err') p.reject(new Error(o.msg || '本地语音合成失败'));
    else p.resolve(o);
  }
  async ready(timeoutMs = 15000) {
    this.ensureStarted();
    let timer;
    try {
      await Promise.race([
        this.readyPromise,
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Windows 本地语音启动超时')), timeoutMs); })
      ]);
    } finally { clearTimeout(timer); }
  }
  _request(obj, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!this.alive || !this.proc) { reject(new Error('本地语音未就绪')); return; }
      const id = 'q' + (++this.seq);
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('本地语音响应超时'));
        // 工作进程可能卡在 Speak 上，直接重启，下一次请求会自动恢复
        try { this.proc && this.proc.kill(); } catch (e) { /* ignore */ }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.proc.stdin.write(JSON.stringify(Object.assign({ id }, obj)) + '\n');
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }
  async listVoices() {
    await this.ready();
    const r = await this._request({ cmd: 'list' }, 10000);
    let vs = r.voices || [];
    if (!Array.isArray(vs)) vs = [vs];
    return vs;
  }
  async speak(text, voice, outPath, rateInt) {
    await this.ready();
    const b64 = s => Buffer.from(String(s), 'utf8').toString('base64');
    return this._request({
      cmd: 'speak',
      textB64: b64(text),
      outB64: b64(outPath),
      voiceB64: voice ? b64(voice) : '',
      rate: clamp(Math.round(rateInt), -10, 10)
    }, 25000);
  }
  restart() {
    try { if (this.proc) this.proc.kill(); } catch (e) { /* ignore */ }
    // 等旧进程真正退出后再起新的
    this.proc = null;
    this.alive = false;
    this.pending.forEach(p => { clearTimeout(p.timer); try { p.reject(new Error('本地语音已重启')); } catch (e) {} });
    this.pending.clear();
  }
  /** 空闲释放：结束当前常驻进程但保留可再次启动的能力（与 dispose 不同） */
  shutdown() {
    const proc = this.proc;
    this.proc = null;
    this.alive = false;
    this.rl = null;
    this.readyResolved = false;
    this.readyPromise = null;
    this._resolveReady = null;
    this._rejectReady = null;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      try { p.reject(new Error('本地语音空闲释放')); } catch (e) { /* ignore */ }
    }
    this.pending.clear();
    if (!proc) return;
    try { proc.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n'); } catch (e) { /* ignore */ }
    setTimeout(() => { try { proc.kill(); } catch (e) { /* ignore */ } }, 300);
  }

  dispose() {
    this.disposed = true;
    try {
      if (this.proc && this.alive) this.proc.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n');
    } catch (e) { /* ignore */ }
    const proc = this.proc;
    setTimeout(() => { try { if (proc) proc.kill(); } catch (e) {} }, 300);
  }
}

/* ============================================================
   听书引擎（主进程）：统一队列 / 预取 / 缓存 / 看门狗
   事件经 'tts:event' 发回页面：
     start  id       开始播放某句（页面高亮）
     audio  {id,mime,data}  待播放音频（页面 <audio> 播放）
     error  id       单句失败（自动跳下一句）
     fatal  msg      连续失败，终止
     preview / previewErr    试听
   ============================================================ */
class TTSEngine {
  constructor(opts) {
    this.userDataDir = opts.userDataDir;
    this.send = opts.send || (() => {});
    this.log = opts.log || (() => {});
    this.onActiveChange = opts.onActiveChange || (() => {});
    this.cacheDir = path.join(this.userDataDir, 'tts-cache');
    this.tmpDir = path.join(this.cacheDir, 'tmp');
    this.cache = new TTSCache(this.cacheDir, process.env.YIYUE_TTS_CACHE_MB ? Number(process.env.YIYUE_TTS_CACHE_MB) * 1024 * 1024 : undefined);

    let script = path.join(__dirname, 'sapi-worker.ps1');
    if (script.includes('app.asar')) script = script.replace('app.asar', 'app.asar.unpacked');
    this.sapiScript = script;
    this.worker = new SapiWorker(script, this.log);
    this.sapiVoices = [];
    this.sapiLoaded = false;
    this.sapiError = '';

    this.edgePool = new Map();
    this.engine = process.env.YIYUE_TTS_ENGINE === 'sapi' ? 'sapi' : 'edge';
    this.voice = this.engine === 'edge' ? EDGE_DEFAULT_VOICE : '';
    this.rate = 1.0;
    this.pitch = 1.0;

    this.items = [];
    this.index = -1;
    this.gen = 0;
    this.curId = null;
    this.curText = '';
    this.active = false;
    this.paused = false;
    this.failStreak = 0;
    this.prefetch = new Map();
    this.watchdog = null;
    this.previewSeq = 0;
    this._initialized = null;
    this._sapiLoading = null;
    this._sapiIdle = null;
  }

  init() {
    if (this._initialized) return this._initialized;
    this._initialized = (async () => {
      await fsp.mkdir(this.tmpDir, { recursive: true }).catch(() => {});
      await this.cache.init().catch(() => {});
      /* 不在启动时拉起本地语音子进程（约 80MB 常驻）和在线连接：
         第一次打开音色面板 / 选用本地语音时再按需加载，空闲一段时间自动释放。 */
    })();
    return this._initialized;
  }

  /** 按需加载 Windows 本地语音（幂等；加载完成通知页面刷新音色列表） */
  ensureSapiLoaded() {
    if (this.sapiLoaded) return Promise.resolve();
    if (this._sapiLoading) return this._sapiLoading;
    if (this._sapiIdle) { clearTimeout(this._sapiIdle); this._sapiIdle = null; }
    this._sapiLoading = this._loadSapi().then(() => {
      this._sapiLoading = null;
      this.emit('voices', '');
      this._scheduleSapiIdle();
    }, () => { this._sapiLoading = null; });
    return this._sapiLoading;
  }

  _sapiIdleMs() {
    const n = Number(process.env.YIYUE_SAPI_IDLE_MS);
    return n > 0 ? n : 180000;
  }

  _scheduleSapiIdle() {
    if (this._sapiIdle) clearTimeout(this._sapiIdle);
    this._sapiIdle = setTimeout(() => {
      this._sapiIdle = null;
      if (this.active || this.paused || this._sapiLoading) { this._scheduleSapiIdle(); return; }
      this._unloadSapi();
    }, this._sapiIdleMs());
  }

  _unloadSapi() {
    try { this.worker.shutdown(); } catch (e) { /* ignore */ }
    this.sapiLoaded = false;
    this.sapiVoices = [];
    this.sapiError = '';
    /* 不通知页面清空列表：已打开的面板/已选音色仍可点击，真正用到时会自动重新加载 */
  }

  async _loadSapi() {
    try {
      await this.worker.ready();
      const raw = await this.worker.listVoices();
      this.sapiVoices = raw.map(sapiVoiceMeta).filter(Boolean);
      // 中文音色排前，其次按名称排序
      this.sapiVoices.sort((a, b) => {
        const za = /^zh/i.test(a.culture || '') ? 0 : 1;
        const zb = /^zh/i.test(b.culture || '') ? 0 : 1;
        return za - zb || a.label.localeCompare(b.label, 'zh-CN');
      });
      this.sapiError = this.sapiVoices.length ? '' : '这台电脑没有可用的系统语音包';
    } catch (e) {
      this.log('[sapi] load voices failed: ' + ((e && e.message) || e));
      this.sapiVoices = [];
      this.sapiError = 'Windows 本地语音不可用：' + String((e && e.message) || e).slice(0, 120);
    }
    this.sapiLoaded = true;
    if (this.engine === 'sapi') {
      if (!this._sapiVoiceNames().includes(this.voice)) {
        const def = this._defaultSapiVoice();
        this.voice = def ? def.voice : '';
      }
      if (!this.sapiError) this.emit('ready', '');
    }
  }

  _sapiVoiceNames() { return this.sapiVoices.map(v => v.voice); }
  _defaultSapiVoice() {
    return this.sapiVoices.find(v => /huihui/i.test(v.voice))
      || this.sapiVoices.find(v => /^zh/i.test(v.culture || '') && v.gender === 'female')
      || this.sapiVoices.find(v => /^zh/i.test(v.culture || ''))
      || this.sapiVoices[0] || null;
  }

  emit(ev, payload) {
    try { this.send('tts:event', ev == null ? '' : String(ev), payload == null ? '' : String(payload)); } catch (e) { this.log('tts emit failed: ' + e.message); }
  }

  /* ---------- 状态 / 音色 / 设置 ---------- */
  state() {
    if (this.engine === 'sapi') {
      if (!this.sapiLoaded) { this.ensureSapiLoaded(); return 'init'; }
      if (this.sapiError) return 'fail|' + this.sapiError;
      if (!this.voice) return 'fail|没有可用的本地语音，请在「音色」里选择其他语音';
    }
    return 'ready';
  }

  voices() {
    const out = edgeVoices();
    for (const v of this.sapiVoices) out.push(v);
    return out;
  }

  engines() {
    return [
      { name: 'edge', label: '神经语音 · 在线', available: true },
      { name: 'sapi', label: '本地语音 · 离线', available: this.sapiLoaded ? !this.sapiError : true }
    ];
  }

  setEngine(name) {
    const e = name === 'sapi' ? 'sapi' : 'edge';
    if (e === this.engine) {
      // 即使引擎没变也做一次校验，避免残留无效音色
      if (e === 'sapi' && this.sapiLoaded && !this._sapiVoiceNames().includes(this.voice)) {
        const def = this._defaultSapiVoice();
        this.voice = def ? def.voice : '';
      }
      return 'ok';
    }
    this.engine = e;
    if (e === 'edge') {
      if (!EDGE_IDS.has(this.voice)) this.voice = EDGE_DEFAULT_VOICE;
    } else {
      if (!this.sapiLoaded) { this.ensureSapiLoaded(); return 'ok'; }
      const def = this._defaultSapiVoice();
      if (!this._sapiVoiceNames().includes(this.voice)) this.voice = def ? def.voice : '';
    }
    return 'ok';
  }

  setVoice(fullName) {
    const raw = String(fullName || '').trim();
    if (!raw) return 'ok';
    const i = raw.indexOf(':');
    const eng = i > 0 ? raw.slice(0, i) : '';
    const nm = i > 0 ? raw.slice(i + 1) : raw;
    if (eng === 'edge') {
      this.engine = 'edge';
      if (EDGE_IDS.has(nm)) this.voice = nm;
      else if (!EDGE_IDS.has(this.voice)) this.voice = EDGE_DEFAULT_VOICE;
    } else if (eng === 'sapi') {
      this.engine = 'sapi';
      if (this.sapiLoaded) {
        if (this._sapiVoiceNames().includes(nm)) this.voice = nm;
        else {
          const def = this._defaultSapiVoice();
          this.voice = def ? def.voice : '';
        }
      } else {
        // 音色列表尚未就绪，先记下名字，加载完成后校验
        this.voice = nm;
        this.ensureSapiLoaded().then(() => {
          if (this.engine === 'sapi' && this.sapiLoaded && !this._sapiVoiceNames().includes(this.voice)) {
            const def = this._defaultSapiVoice();
            this.voice = def ? def.voice : '';
          }
          this.emit('voices', '');
        });
      }
    }
    return 'ok';
  }

  tune(rate, pitch) {
    const r = Number(rate);
    const p = Number(pitch);
    if (isFinite(r)) this.rate = clamp(Math.round(r * 100) / 100, 0.5, 2.5);
    if (isFinite(p)) this.pitch = clamp(Math.round(p * 100) / 100, 0.8, 1.2);
    return this.rate + '|' + this.pitch;
  }

  getConfig() {
    return { engine: this.engine, voice: this.voice, rate: this.rate, pitch: this.pitch, state: this.state() };
  }

  async refresh() {
    this.sapiLoaded = false;
    this.sapiError = '';
    try { this.worker.restart(); } catch (e) { /* ignore */ }
    await sleep(250);
    await this._loadSapi();
    this.emit('voices', '');
    this._scheduleSapiIdle();
    return this.getConfig();
  }

  /* ---------- 合成 ---------- */
  _key(text) {
    return crypto.createHash('sha1')
      .update([this.engine, this.voice, this.rate.toFixed(2), this.pitch.toFixed(2), text].join('\u0001'))
      .digest('hex');
  }

  _edgePoolGet(voice) {
    let c = this.edgePool.get(voice);
    if (c) return c;
    const tts = new MsEdgeTTS({ connectionTimeoutMs: 9000, synthesisTimeoutMs: 18000 });
    c = { tts, meta: null };
    c.meta = tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
    c.meta.catch(() => { if (this.edgePool.get(voice) === c) this.edgePool.delete(voice); });
    this.edgePool.set(voice, c);
    return c;
  }

  _edgeEvict(voice, c) {
    if (this.edgePool.get(voice) !== c) return;
    this.edgePool.delete(voice);
    try { c.tts.close(); } catch (e) { /* ignore */ }
  }

  async _edgeOnce(text, voice) {
    const c = this._edgePoolGet(voice);
    let stream;
    try {
      await c.meta;
      if (this.edgePool.get(voice) !== c) throw new Error('EDGE_RECONNECT');
      const r = await c.tts.toStream(escapeXml(text), { rate: this.rate, pitch: '+0Hz', volume: 100 });
      stream = r.audioStream;
    } catch (e) {
      this._edgeEvict(voice, c);
      throw e;
    }
    return await new Promise((resolve, reject) => {
      let done = false;
      const chunks = [];
      const finish = (err, buf) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (err) reject(err); else resolve(buf);
      };
      const timer = setTimeout(() => {
        this._edgeEvict(voice, c);
        finish(new Error('EDGE_TIMEOUT'));
      }, 22000);
      stream.on('data', d => chunks.push(Buffer.from(d)));
      stream.on('end', () => finish(null, Buffer.concat(chunks)));
      stream.on('close', () => setTimeout(() => { if (!done) finish(null, Buffer.concat(chunks)); }, 40));
      stream.on('error', e => finish(e));
    });
  }

  async _synthEdge(text) {
    const voice = EDGE_IDS.has(this.voice) ? this.voice : EDGE_DEFAULT_VOICE;
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const buf = await this._edgeOnce(text, voice);
        if (!buf || buf.length < 128) throw new Error('在线语音返回了空音频');
        return buf;
      } catch (e) {
        lastErr = e;
        const c = this.edgePool.get(voice);
        if (c) this._edgeEvict(voice, c);
        if (String(e && e.message) === 'EDGE_TIMEOUT') break;
        if (attempt === 0) await sleep(180);
      }
    }
    throw lastErr || new Error('在线语音合成失败');
  }

  async _synthSapi(text, key) {
    if (this._sapiIdle) { clearTimeout(this._sapiIdle); this._sapiIdle = null; }
    if (!this.sapiLoaded) { try { await this.ensureSapiLoaded(); } catch (e) { /* ignore */ } }
    if (this.sapiError) throw new Error(this.sapiError);
    const sapiVoices = this._sapiVoiceNames();
    let voice = this.voice;
    if (!sapiVoices.includes(voice)) {
      const def = this._defaultSapiVoice();
      voice = def ? def.voice : '';
    }
    if (!voice) throw new Error('没有可用的本地语音');
    const tmp = path.join(this.tmpDir, key + '-' + process.pid + '-' + Date.now() + '.wav');
    const rateInt = clamp(Math.round((this.rate - 1) * 6), -10, 10);
    try {
      await this.worker.speak(text, voice, tmp, rateInt);
      const st = await fsp.stat(tmp);
      if (!st.isFile() || st.size < 512) throw new Error('本地语音没有生成有效音频');
      return await fsp.readFile(tmp);
    } finally {
      fsp.unlink(tmp).catch(() => {});
      if (!this.active) this._scheduleSapiIdle();
    }
  }

  async _synthWithCache(text) {
    const key = this._key(text);
    const ext = this.engine === 'edge' ? 'mp3' : 'wav';
    const mime = this.engine === 'edge' ? 'audio/mpeg' : 'audio/wav';
    if (this.cache.ready) {
      const hit = await this.cache.get(key, ext);
      if (hit) return { buffer: hit, mime, cached: true };
    }
    let buffer;
    if (this.engine === 'edge') buffer = await this._synthEdge(text);
    else buffer = await this._synthSapi(text, key);
    if (this.cache.ready) await this.cache.set(key, ext, buffer).catch(() => {});
    return { buffer, mime, cached: false };
  }

  /* ---------- 队列控制 ---------- */
  play(itemsJson) {
    let arr;
    try { arr = typeof itemsJson === 'string' ? JSON.parse(itemsJson) : itemsJson; } catch (e) { arr = null; }
    if (!Array.isArray(arr)) arr = [];
    const items = [];
    for (const it of arr) {
      if (Array.isArray(it) && it.length >= 2 && String(it[1] || '').trim()) {
        items.push([String(it[0]), String(it[1]).replace(/\s+/g, ' ').trim()]);
      }
    }
    this.gen++;
    this._clearWatchdog();
    this.items = items;
    this.index = 0;
    this.curId = null;
    this.curText = '';
    this.paused = false;
    this.failStreak = 0;
    this.prefetch.clear();
    if (!items.length) { this._setActive(false); return; }
    this._setActive(true);
    this._sendCurrent(this.gen);
  }

  _setActive(on) {
    const changed = this.active !== !!on;
    this.active = !!on;
    if (!changed) return;
    try { this.onActiveChange(this.active); } catch (e) { /* ignore */ }
    if (this.active) {
      if (this._sapiIdle) { clearTimeout(this._sapiIdle); this._sapiIdle = null; }
    } else if (this.sapiLoaded) {
      this._scheduleSapiIdle();
    }
  }

  _clearWatchdog() {
    if (this.watchdog) { clearTimeout(this.watchdog); this.watchdog = null; }
  }

  _armWatchdog(id, text) {
    this._clearWatchdog();
    const ms = Math.max(50000, 35000 + text.length * 1000);
    this.watchdog = setTimeout(() => {
      this.watchdog = null;
      if (this.paused) return;
      if (this.curId === id && this.active) this._failCurrent(new Error('播放超时，已跳到下一句'));
    }, ms);
  }

  async _sendCurrent(g) {
    if (g !== this.gen) return;
    if (this.index < 0 || this.index >= this.items.length) return;
    const item = this.items[this.index];
    const [id, text] = item;
    let audio;
    try {
      audio = await this._currentAudio(item);
    } catch (e) {
      if (g !== this.gen) return;
      this._failCurrent(e);
      return;
    }
    if (g !== this.gen) return;
    this.prefetch.delete(id);
    this.curId = id;
    this.curText = text;
    this.failStreak = 0;
    this.emit('start', id);
    this.emit('audio', JSON.stringify({ id, mime: audio.mime, data: audio.buffer.toString('base64') }));
    this._armWatchdog(id, text);
    this._prefetchNext(g);
  }

  _currentAudio(item) {
    const id = item[0];
    const p = this.prefetch.get(id);
    if (p) return p.promise;
    return this._synthWithCache(item[1]);
  }

  _prefetchNext(g) {
    for (let j = this.index + 1; j <= Math.min(this.index + 2, this.items.length - 1); j++) {
      const it = this.items[j];
      if (!it || this.prefetch.has(it[0])) continue;
      const entry = { promise: null };
      entry.promise = this._synthWithCache(it[1]).catch(err => {
        if (this.prefetch.get(it[0]) === entry) this.prefetch.delete(it[0]);
        throw err;
      });
      entry.promise.catch(() => {});
      this.prefetch.set(it[0], entry);
    }
  }

  _failCurrent(err) {
    const g = this.gen;
    this._clearWatchdog();
    const id = this.curId;
    this.curId = null;
    this.curText = '';
    this.failStreak++;
    this.emit('error', id || '');
    if (this.failStreak >= 3) {
      this.emit('fatal', friendlyError(err, this.engine));
      this._halt();
      return;
    }
    this.index++;
    if (this.index < this.items.length) {
      this._sendCurrent(g);
    } else {
      this.emit('fatal', friendlyError(err, this.engine));
      this._halt();
    }
  }

  _halt() {
    this.gen++;
    this._clearWatchdog();
    this.items = [];
    this.index = -1;
    this.curId = null;
    this.curText = '';
    this.prefetch.clear();
    this.paused = false;
    this._setActive(false);
  }

  onAudioEnded(id) {
    if (!this.active || !this.curId || String(id) !== this.curId) return;
    this._clearWatchdog();
    this.curId = null;
    this.curText = '';
    this.index++;
    if (this.index < this.items.length) {
      this._sendCurrent(this.gen);
    }
    // 队列最后一句播完：等页面决定「进入下一章」(再次 play) 或「停止」(stop)
  }

  onAudioError(id, msg) {
    if (!this.active || !this.curId || String(id) !== this.curId) return;
    const m = String(msg || '');
    if (m.indexOf('PLAY:') === 0) {
      /* 合成没问题，是系统放不出声（没有输出设备 / 音频管线异常）。
         页面已经重建播放器重试过一次，仍失败就直接给出明确原因并停下，不再把“播放失败”误报成“合成失败”。 */
      this._clearWatchdog();
      this.emit('fatal', '无法播放语音，请检查系统默认音频输出设备');
      this._halt();
      return;
    }
    this._failCurrent(new Error(m || '音频播放失败'));
  }

  pause() {
    this.paused = true;
    this._clearWatchdog();
  }

  resume() {
    this.paused = false;
    if (this.active && this.curId) this._armWatchdog(this.curId, this.curText || '');
  }

  stop() {
    this._halt();
  }

  async preview(text) {
    const seq = ++this.previewSeq;
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    try {
      const audio = await this._synthWithCache(clean);
      if (seq !== this.previewSeq) return;
      this.emit('preview', JSON.stringify({ id: 'preview:' + seq, mime: audio.mime, data: audio.buffer.toString('base64') }));
    } catch (e) {
      if (seq !== this.previewSeq) return;
      this.emit('previewErr', friendlyError(e, this.engine));
    }
  }

  dispose() {
    this.stop();
    if (this._sapiIdle) { clearTimeout(this._sapiIdle); this._sapiIdle = null; }
    try { this.worker.dispose(); } catch (e) { /* ignore */ }
    for (const [, c] of this.edgePool) { try { c.tts.close(); } catch (e) { /* ignore */ } }
    this.edgePool.clear();
  }
}

module.exports = { TTSEngine, TTSCache, SapiWorker, escapeXml, friendlyError };
