// 临时手动测试：直接驱动 PowerShell SAPI 工作进程
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const readline = require('readline');

const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'src', 'sapi-worker.ps1')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
ps.stderr.on('data', d => console.error('STDERR', d.toString()));
const rl = readline.createInterface({ input: ps.stdout });
const waiters = new Map();
rl.on('line', line => {
  let o; try { o = JSON.parse(line); } catch (e) { console.log('RAW', line); return; }
  console.log('EV', JSON.stringify(o).slice(0, 300));
  if (o.id && waiters.has(o.id)) { waiters.get(o.id)(o); waiters.delete(o.id); }
});
function req(obj) { return new Promise(res => { if (obj.id) waiters.set(obj.id, res); ps.stdin.write(JSON.stringify(obj) + '\n'); }); }
(async () => {
  await new Promise(r => setTimeout(r, 1200));
  await req({ cmd: 'list', id: 'l1' });
  const out = path.join(os.tmpdir(), 'yiyue-sapi-test.wav');
  const t0 = Date.now();
  const b64 = s => Buffer.from(s, 'utf8').toString('base64');
  const r = await req({ cmd: 'speak', id: 's1', textB64: b64('你好，欢迎使用亿阅听书。这是一段离线语音测试。'), outB64: b64(out), voiceB64: b64('Microsoft Huihui Desktop'), rate: 3 });
  console.log('speak result', r, 'ms', Date.now() - t0, 'exists', fs.existsSync(out), fs.existsSync(out) ? fs.statSync(out).size : 0);
  ps.kill();
})();
