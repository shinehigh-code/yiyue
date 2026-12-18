// 手动探针：不起 Electron，直接驱动 TTSEngine，验证双引擎 / 缓存 / 预取 / 出错跳过
const path = require('path');
const fs = require('fs');
const os = require('os');
const { TTSEngine } = require('../src/tts');
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yiyue-tts-probe-'));
let seq = 0;
const t0 = Date.now();
const log = (...a) => console.log('[' + String(Date.now() - t0).padStart(5) + 'ms]', ...a);
const events = [];
let resolveDone;
let ended = 0;
let total = 0;
let curResolve = null;
const eng = new TTSEngine({
  userDataDir,
  log: (...a) => log('LOG', ...a),
  send: (ch, ev, payload) => {
    if (ch !== 'tts:event') return;
    events.push({ ev, t: Date.now() - t0 });
    if (ev === 'start') log('EVENT start', payload);
    else if (ev === 'audio') {
      const o = JSON.parse(payload);
      log('EVENT audio', o.id, o.mime, 'b64len', o.data.length);
      ended++;
      const ms = 80;
      setTimeout(() => {
        eng.onAudioEnded(o.id);
        if (ended === total && resolveDone) resolveDone();
      }, ms);
    } else log('EVENT', ev, String(payload).slice(0, 180));
  }
});
function playAndWait(items, waitMs = 60000) {
  return new Promise(async (resolve, reject) => {
    ended = 0; total = items.length;
    const tm = setTimeout(() => reject(new Error('play wait timeout')), waitMs);
    resolveDone = () => { clearTimeout(tm); resolve(); };
    eng.play(JSON.stringify(items));
  });
}
(async () => {
  await eng.init();
  log('state', eng.state(), 'config', JSON.stringify(eng.getConfig()));
  log('voices', eng.voices().length, eng.voices().slice(0, 2).map(v => v.name + '=' + v.label).join(', '));
  log('sapi voices', eng.sapiVoices.map(v => v.name + '=' + v.label).join(', '));

  // 在线引擎：3 句（验证预取）
  eng.setVoice('edge:zh-CN-XiaoxiaoNeural');
  eng.tune(1.0, 1.0);
  await playAndWait([['g:0:0', '第一句，欢迎使用亿阅听书。'], ['g:0:1', '第二句，这是在线神经语音。'], ['g:0:2', '第三句，测试预取与缓存。']]);
  log('EDGE play done in', events.filter(e => e.ev === 'audio').length, 'audio events');

  // 再播一次应该全部命中缓存
  const before = events.length;
  await playAndWait([['g:1:0', '第一句，欢迎使用亿阅听书。'], ['g:1:1', '第二句，这是在线神经语音。']]);
  const cacheFiles = fs.readdirSync(path.join(userDataDir, 'tts-cache')).filter(n => /\.(mp3|wav)$/.test(n));
  log('replay done; cache files', cacheFiles.length);

  // 本地 SAPI 引擎
  eng.setVoice('sapi:Microsoft Huihui Desktop');
  eng.tune(1.25, 1.0);
  log('state after sapi', eng.state());
  const b2 = events.length;
  await playAndWait([['g:2:0', '第一句，这是本地离线语音。'], ['g:2:1', '第二句，不需要联网也能听。']]);
  const audioEvs = events.slice(b2).filter(e => e.ev === 'audio').map(e => JSON.parse(e.payload_ || '{}'));
  log('SAPI play done; events', events.slice(b2).map(e => e.ev).join(','));

  // 试听
  eng.preview('这是试听。');
  await new Promise(r => setTimeout(r, 2500));
  log('events tail', events.slice(-4).map(e => e.ev).join(','));

  // 错误跳过：用一个无效 SAPI 音色名直接驱动（先设置一个不存在的名字，会被回退，因此改为临时破坏缓存目录权限不可行）
  log('cache size bytes', eng.cache.bytes);
  eng.dispose();
  setTimeout(() => { try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (e) {} process.exit(0); }, 500);
})().catch(e => { console.error('PROBE FAILED', e); process.exit(1); });
