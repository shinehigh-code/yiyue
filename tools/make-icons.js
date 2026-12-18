'use strict';

/*
 * 生成亿阅 Windows 应用图标（多尺寸）。
 *
 * 极简大色块风格，只保留原版图标最核心的书本识别元素：
 *   深色圆角底板 + 两块白色实心书页（中间留出深色书脊缝）
 * 不再画外层封皮细线、中缝线条、灰色文字线和橙色圆点——细节越少，16/24/32px 越干净。
 * 所有尺寸都由同一套矢量坐标按目标像素直接渲染：
 *   - 16/20px（S）：书脊缝加宽、整体占位略放大，保证两页分得开、橙色点看得见
 *   - 输出 16/20/24/32/40/48/64/128/256/512 PNG 到 build/icons/
 *   - 输出 build/icon-256.png、build/icon.png(512) 与 build/icons/preview.png 预览
 *
 * 用法：
 *   env -u ELECTRON_RUN_AS_NODE node_modules/electron/dist/electron.exe tools/make-icons.js
 *   python tools/make_ico.py
 */

const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('no-sandbox');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'build', 'icons');
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256, 512];

const PAGE_JS = `
function rr(ctx, x, y, w, h, r){
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

/* 单页实心色块（左页），24 单位坐标；右页由镜像得到 */
function pagePath(ctx, gx){
  var OUT = 4.7, IN = 12 - gx;
  var TOP = 6.3, TOP_IN = 9.0;
  var BOT = 16.6, BOT_IN = 17.8;
  var R = 1.0;
  ctx.beginPath();
  ctx.moveTo(OUT + R, TOP);
  /* 上沿：外侧平缓，靠近书脊处向下收 */
  ctx.bezierCurveTo(8.9, TOP, 10.85, 7.45, IN, TOP_IN);
  /* 靠近书脊的一侧垂直向下 */
  ctx.lineTo(IN, BOT_IN);
  /* 下沿：从中缝回到外侧 */
  ctx.bezierCurveTo(10.85, 17.1, 8.9, BOT, OUT + R, BOT);
  ctx.quadraticCurveTo(OUT, BOT, OUT, BOT - R);
  ctx.lineTo(OUT, TOP + R);
  ctx.quadraticCurveTo(OUT, TOP, OUT + R, TOP);
  ctx.closePath();
}

function drawIcon(ctx, size){
  var bucket = size <= 20 ? 'S' : (size <= 32 ? 'M' : 'L');
  var m = bucket === 'S' ? 0.3 : 0.4;
  var r = bucket === 'S' ? 5.4 : 5.3;

  ctx.save();
  ctx.scale(size / 24, size / 24);
  ctx.clearRect(0, 0, 24, 24);

  /* 1) 深色圆角底板：一块干净的深灰黑大色块 */
  rr(ctx, m, m, 24 - 2 * m, 24 - 2 * m, r);
  var bg = ctx.createLinearGradient(4, 2, 20, 22);
  bg.addColorStop(0, '#24272F');
  bg.addColorStop(0.5, '#13151A');
  bg.addColorStop(1, '#07080B');
  ctx.fillStyle = bg;
  ctx.fill();

  /* 2) 两页白色大色块：中间留出深色书脊缝（小尺寸缝更宽，避免糊在一起） */
  var gx = bucket === 'S' ? 0.56 : (bucket === 'M' ? 0.46 : 0.38);
  var wg = ctx.createLinearGradient(0, 5, 0, 18);
  wg.addColorStop(0, '#FFFFFF');
  wg.addColorStop(1, '#E9EFFA');
  ctx.fillStyle = wg;
  for (var s = 0; s < 2; s++){
    ctx.save();
    if (s === 1){ ctx.translate(24, 0); ctx.scale(-1, 1); }
    pagePath(ctx, gx);
    ctx.fill();
    ctx.restore();
  }

  /* 3) 不画橙色圆点：只保留深色底板 + 两页白色书页两块大色块，越简单越清晰 */
  ctx.restore();
}

function renderIcon(size){
  var c = document.createElement('canvas');
  c.width = size; c.height = size;
  var ctx = c.getContext('2d');
  drawIcon(ctx, size);
  return c;
}

function makePreview(){
  var W = 1000, H = 610;
  var c = document.createElement('canvas');
  c.width = W; c.height = H;
  var g = c.getContext('2d');
  g.fillStyle = '#1F1F1F'; g.fillRect(0, 0, W, 305);
  g.fillStyle = '#F3F3F3'; g.fillRect(0, 305, W, H - 305);
  var sizes = [16, 20, 24, 32, 48, 64];
  for (var row = 0; row < 2; row++){
    var y0 = row === 0 ? 14 : 319;
    g.fillStyle = row === 0 ? 'rgba(255,255,255,.55)' : 'rgba(0,0,0,.5)';
    g.font = '12px "Microsoft YaHei", sans-serif';
    g.fillText('极简大色块版 · 实际尺寸 / 4 倍放大（' + (row === 0 ? '深色任务栏' : '浅色任务栏') + '）', 20, y0 + 10);
    var x = 24;
    for (var i = 0; i < sizes.length; i++){
      var s = sizes[i];
      var ic = renderIcon(s);
      g.drawImage(ic, x, y0 + 26, s, s);
      g.imageSmoothingEnabled = false;
      g.drawImage(ic, x, y0 + 26 + 74, s * 4, s * 4);
      g.imageSmoothingEnabled = true;
      x += Math.max(s, s * 4) + 16;
    }
  }
  return c.toDataURL('image/png');
}
`;

const html = '<!doctype html><meta charset="utf-8"><body><script>' + PAGE_JS + '</script></body>';

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 400, height: 300, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  fs.mkdirSync(OUT, { recursive: true });
  for (const size of SIZES) {
    const url = await win.webContents.executeJavaScript(
      `(function(){ var c = renderIcon(${size}); return c.toDataURL('image/png'); })()`
    );
    const buf = Buffer.from(String(url).split(',')[1], 'base64');
    fs.writeFileSync(path.join(OUT, `icon-${size}.png`), buf);
    if (size === 256) fs.writeFileSync(path.join(ROOT, 'build', 'icon-256.png'), buf);
    if (size === 512) fs.writeFileSync(path.join(ROOT, 'build', 'icon.png'), buf);
    console.log('wrote', `build/icons/icon-${size}.png`, buf.length, 'bytes');
  }
  const prev = await win.webContents.executeJavaScript('makePreview()');
  fs.writeFileSync(path.join(OUT, 'preview.png'), Buffer.from(String(prev).split(',')[1], 'base64'));
  console.log('wrote build/icons/preview.png');
  app.quit();
}).catch(err => {
  console.error(err);
  app.exit(1);
});
