'use strict';

/*
 * 亿阅 Windows 端到端回归测试（npm test）
 * 真实启动 Electron 窗口，通过 CDP 驱动页面，覆盖：
 *   1. 多格式导入（txt / gbk / big5 / md / csv / json / log / rtf / html / docx / epub）
 *   2. 打开阅读、图片内联、简繁转换、全文搜索、书签
 *   3. 选字段落、复制、全选、快捷键命令、设置项
 *   4. 导出 TXT（写入 YIYUE_DOWNLOAD_DIR/亿阅）
 *   5. 无痕阅读、私密空间 6 位密码
 *   6. 网址抓取（内网地址拦截 + 公网示例页抓取）
 *   7. 听书：定时关闭（按时暂停 / 本章结束停）、关闭自动连播
 *   8. 重启后 IndexedDB 持久化、文件关联参数启动自动导入
 * 列表页交互（听书选位、私密空间 PIN 弹窗）另见 tests/tts-pick-ui.js / tests/vault-ui.js
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { App, sleep, ROOT } = require('./cdp');

const FX = path.join(__dirname, 'fixtures');
const SHOTS = path.join(ROOT, 'work');

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { passed++; console.log('PASS  ' + name); }
  else {
    failed++; failures.push(name);
    console.log('FAIL  ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : ''));
  }
}
function warn(msg) { console.log('WARN  ' + msg); }
const J = v => JSON.stringify(v);

async function importBuf(app, name, buf) {
  const data = buf.toString('base64');
  return app.eval(
    `(async()=>{ const y=window.__yiyue; const bin=atob(${J(data)}); const u=new Uint8Array(bin.length); ` +
    `for(let i=0;i<bin.length;i++) u[i]=bin.charCodeAt(i); await y.handleFiles([new File([u], ${J(name)})]); ` +
    `return y.state.all.length; })()`
  );
}
function importFx(app, file) { return importBuf(app, file, fs.readFileSync(path.join(FX, file))); }
function importText(app, name, text) { return importBuf(app, name, Buffer.from(text, 'utf8')); }

async function waitFile(p, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fs.existsSync(p)) return true; await sleep(120); }
  return false;
}

(async () => {
  const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yiyue-dl-'));
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'yiyue-ud-'));
  const env = { YIYUE_DOWNLOAD_DIR: dlDir };
  let app = new App({ userData, env });
  let app2 = null, app3 = null;
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<html><body><h1>local</h1></body></html>'); });

  try {
    await app.launch();
    await app.waitFor(`window.__yiyue.state.all.length >= 1`, 10000);

    /* ================= 1. 启动环境 ================= */
    const info = JSON.parse(await app.eval(`JSON.stringify({
      desktop: document.documentElement.classList.contains('desktop'),
      origin: location.origin,
      native: !!(window.YiyueNative && window.YiyueNative.desktop),
      platform: window.YiyueNative.platform,
      info: window.YiyueNative.appInfo(),
      seed: window.__yiyue.state.all.some(b => /使用说明/.test(b.title)),
      haptic: !!document.querySelector('#segHaptic')
    })`));
    console.log('info:', J(info));
    check('以桌面模式运行（app:// 协议 + 原生桥）', info.desktop && info.origin === 'app://yiyue' && info.native && info.platform === 'win32');
    check('内置《亿阅 · 使用说明》已就位', info.seed === true);
    check('桌面端设置面板不含触感选项', info.haptic === false);
    check('原生桥 buzz 为空操作', (await app.eval(`window.YiyueNative.buzz(20)`)) === false);

    /* ================= 2. 多格式导入 ================= */
    const files = ['sample.txt', 'sample-gbk.txt', 'sample-big5.txt', 'sample.md', 'sample.csv', 'sample.json', 'sample.log', 'sample.rtf', 'sample.html', 'sample.docx', 'sample.epub'];
    for (const f of files) await importFx(app, f);
    await sleep(300);
    const rawAll = await app.eval(`JSON.stringify(window.__yiyue.state.all.map(b => ({id:b.id,title:b.title,format:b.format,chars:b.chars,toc:b.toc.map(t=>t.title),html:b.html.length,img:/<img/i.test(b.html),table:/<table/i.test(b.html),script:/<script/i.test(b.html)})))`);
    const books = JSON.parse(rawAll);
    console.log('imported:', books.map(b => b.format + ':' + b.title + '(' + b.toc.length + '章,' + b.chars + '字)').join(' | '));
    const pick = (fmt, title) => books.find(b => b.format === fmt && b.title === title);

    const bTxt = pick('TXT', 'sample');
    const bGbk = pick('TXT', 'sample-gbk');
    const bBig5 = pick('TXT', 'sample-big5');
    const bMd = pick('MD', 'sample');
    const bCsv = pick('CSV', 'sample');
    const bJson = pick('JSON', 'sample');
    const bLog = pick('LOG', 'sample');
    const bRtf = pick('RTF', 'sample');
    const bHtml = pick('HTML', 'HTML 测试书');
    const bDocx = pick('DOCX', 'DOCX 测试书');
    const bEpub = pick('EPUB', 'EPUB 测试书');

    check('导入 11 个文件后书架共 12 本（含使用说明）', books.length === 12, books.length);
    check('TXT 自动识别两章目录', !!bTxt && bTxt.toc.length === 2 && /第一章/.test(bTxt.toc[0]) && /第二章/.test(bTxt.toc[1]), bTxt && bTxt.toc);
    check('GBK/GB18030 编码 TIX 正确解码并分章', !!bGbk && bGbk.toc.length === 2 && bGbk.chars > 20, bGbk);
    check('Big5 繁体 TXT 正确解码并分章', !!bBig5 && bBig5.toc.length === 2 && /風起/.test(bBig5.toc[0]), bBig5 && bBig5.toc);
    check('Markdown 渲染表格', !!bMd && bMd.table && bMd.toc.length >= 2, bMd);
    check('CSV 按纯文本导入', !!bCsv && bCsv.chars > 5);
    check('JSON 按纯文本导入', !!bJson && bJson.chars > 5);
    check('LOG 按纯文本导入', !!bLog && bLog.chars > 5);
    check('RTF 提取正文（含 Unicode 中文）', !!bRtf && bRtf.chars > 10 && bRtf.toc.length >= 1, bRtf && bRtf.toc);
    check('HTML 使用 <title> 并剔除脚本', !!bHtml && bHtml.script === false && bHtml.img === true, bHtml);
    check('DOCX 读取 core 标题、表格与内联图片', !!bDocx && bDocx.table && bDocx.img && bDocx.toc.length === 2, bDocx);
    check('EPUB 读取书名、两章目录与内联图片', !!bEpub && bEpub.img && bEpub.toc.length >= 2, bEpub);

    const textOf = async id => app.eval(`(async()=>{ const y=window.__yiyue; await y.openBook(${J(id)}); await new Promise(r=>setTimeout(r,260)); return document.querySelector('#content').textContent; })()`);
    const tGbk = await textOf(bGbk.id);
    check('GBK 正文内容正确', tGbk.indexOf('山雨欲来风满楼') >= 0, tGbk.slice(0, 40));
    const tBig5 = await textOf(bBig5.id);
    check('Big5 正文内容正确', tBig5.indexOf('這是一本繁體書') >= 0, tBig5.slice(0, 40));
    const tRtf = await textOf(bRtf.id);
    check('RTF 正文内容正确', tRtf.indexOf('Hello RTF') >= 0 && tRtf.indexOf('初入江湖') >= 0, tRtf.slice(0, 60));
    const tHtml = await textOf(bHtml.id);
    check('HTML 正文内容正确且无脚本', tHtml.indexOf('这是来自 HTML 文件的正文') >= 0 && !/alert\(1\)/.test(tHtml));

    const mDocx = JSON.parse(await app.eval(`(async()=>{ const y=window.__yiyue; const b=y.state.all.find(x=>x.title==='DOCX 测试书'); await y.openBook(b.id); await new Promise(r=>setTimeout(r,300)); const im=document.querySelector('#content img'); return JSON.stringify({h:document.querySelector('#content h2')&&document.querySelector('#content h2').textContent, strong:!!document.querySelector('#content strong, #content b'), tbl:!!document.querySelector('#content table'), img: im ? await new Promise(r=>{ if(im.complete && im.naturalWidth>0) r(true); else { im.onload=()=>r(im.naturalWidth>0); im.onerror=()=>r(false); setTimeout(()=>r(false), 2000); } }) : false, reader: !document.querySelector('#reader').classList.contains('hidden')}); })()`));
    check('DOCX 在阅读器中渲染：标题层级 / 粗体 / 表格 / 图片 / 阅读页可见', /Word 测试|Word 结尾/.test(mDocx.h || '') && mDocx.strong && mDocx.tbl && mDocx.img && mDocx.reader, mDocx);
    await app.screenshot(path.join(SHOTS, 'e2e-docx.png'));

    const mEpub = JSON.parse(await app.eval(`(async()=>{ const y=window.__yiyue; const b=y.state.all.find(x=>x.title==='EPUB 测试书'); await y.openBook(b.id); await new Promise(r=>setTimeout(r,300)); const im=document.querySelector('#content img'); const txt=document.querySelector('#content').textContent; return JSON.stringify({t1: txt.indexOf('EPUB 第一章')>=0, t2: txt.indexOf('EPUB 第二章')>=0, img: im ? await new Promise(r=>{ if(im.complete && im.naturalWidth>0) r(true); else { im.onload=()=>r(im.naturalWidth>0); im.onerror=()=>r(false); setTimeout(()=>r(false), 2000); } }) : false}); })()`));
    check('EPUB 两章正文与内联图片正常渲染', mEpub.t1 && mEpub.t2 && mEpub.img, mEpub);

    /* ================= 3. 简繁转换 / 搜索 / 书签 ================= */
    await app.eval(`(async()=>{ const y=window.__yiyue; await y.openBook(${J(bTxt.id)}); })()`);
    await sleep(300);
    await app.eval(`window.__yiyue.setScript('trad')`);
    await sleep(250);
    const trad = await app.eval(`document.querySelector('#content').textContent`);
    check('简繁转换：简体 → 繁体', trad.indexOf('長街燈火通明') >= 0 && trad.indexOf('山雨欲來風滿樓') >= 0, trad.slice(0, 60));
    await app.eval(`window.__yiyue.setScript('orig')`);
    await sleep(250);
    const orig = await app.eval(`document.querySelector('#content').textContent`);
    check('切回原文恢复简体', orig.indexOf('长街灯火通明') >= 0);
    await app.screenshot(path.join(SHOTS, 'e2e-reader.png'));

    await app.eval(`window.__yiyue.renderSearch('灯火')`);
    await app.waitFor(`document.querySelector('#srInput') && /1\\s*\\/\\s*1|共 1 处/.test(document.querySelector('#srCount').textContent)`, 4000);
    check('全文搜索：命中并统计处数', await app.eval(`/1\\s*\\/\\s*1|共 1 处/.test(document.querySelector('#srCount').textContent)`));
    check('界面精简：搜索框不再附带粘贴按钮', await app.eval(`!document.querySelector('#srPaste') && !document.querySelector('#sheetBody .paste')`));
    check('全文搜索：正文出现高亮标记', await app.eval(`document.querySelectorAll('#content mark').length >= 1`));
    await app.eval(`(()=>{ const i=document.querySelector('#srInput'); i.value='绝对不存在的词xyz'; i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); })()`);
    await app.waitFor(`/没有找到/.test(document.querySelector('#srCount').textContent)`, 3000);
    check('全文搜索：无结果时给出提示', true);
    await app.eval(`window.__yiyue.closeSheet()`);
    await sleep(150);
    await app.eval(`window.__yiyue.showModal({ title:'输入测试', input:{ placeholder:'测试' }, buttons:[{ text:'取消' }] })`);
    await sleep(140);
    check('界面精简：输入弹窗不再出现「粘贴」提示按钮', await app.eval(`!document.querySelector('#modal .pw-paste') && document.querySelectorAll('#modalBody button').length === 0`));
    await app.eval(`window.__yiyue.closeModal()`);

    await app.eval(`window.__yiyue.renderMarks()`);
    await app.waitFor(`!!document.querySelector('#addMark')`, 2500);
    await app.eval(`document.querySelector('#addMark').click()`);
    await app.waitFor(`window.__yiyue.state.cur.marks.length === 1`, 4000);
    const markDb = await app.eval(`(async()=>{ const y=window.__yiyue; const all=await y.dbAll(); const b=all.find(x=>x.id===y.state.cur.id); return b.marks.length; })()`);
    check('书签：添加并写入数据库', markDb === 1);
    await sleep(200);
    check('书签：面板列出书签条目', await app.eval(`document.querySelectorAll('#sheetBody .mark-item').length === 1`));
    await app.eval(`document.querySelector('.mark-del').click()`);
    await app.waitFor(`window.__yiyue.state.cur.marks.length === 0`, 4000);
    check('书签：删除后数据库同步', (await app.eval(`(async()=>{ const y=window.__yiyue; const all=await y.dbAll(); return all.find(x=>x.id===y.state.cur.id).marks.length; })()`)) === 0);
    await app.eval(`window.__yiyue.closeSheet()`);
    await sleep(150);

    /* ================= 4. 选字 / 复制 / 快捷键 ================= */
    const selInfo = JSON.parse(await app.eval(`(()=>{ const y=window.__yiyue; const p=document.querySelector('#content p'); const r=document.createRange(); r.selectNodeContents(p); y.applyRange(r, 1); return JSON.stringify({ text:y.SEL.text, len:(y.SEL.text||'').length }); })()`));
    check('选字：选中一段文本', selInfo.len > 3, selInfo);
    await app.eval(`window.__yiyue.showTool()`);
    await sleep(150);
    const hnd = JSON.parse(await app.eval(`(()=>{ const y=window.__yiyue; const a=document.querySelector('#shTop'), b=document.querySelector('#shBot'); const ra=a.getBoundingClientRect(), rb=b.getBoundingClientRect(); const rs=[...y.SEL.range.getClientRects()].filter(r=>r.width>.5); const f=rs[0], l=rs[rs.length-1]; return JSON.stringify({ on:[a.classList.contains('on'), b.classList.contains('on')], stem:!!a.querySelector('.hd-stem')&&!!b.querySelector('.hd-stem'), dot:!!a.querySelector('.hd-dot')&&!!b.querySelector('.hd-dot'), svg:!!a.querySelector('svg'), w:Math.round(ra.width), topOk: ra.top <= f.top - 8 && Math.abs(ra.bottom - f.bottom) < 1.5, botOk: rb.bottom >= l.bottom + 8 && Math.abs(rb.top - l.top) < 1.5 }); })()`));
    check('选字：两端手柄为细竖线+小圆点，竖线贯穿整行并贴在选区左右边界', hnd.on[0] && hnd.on[1] && hnd.stem && hnd.dot && !hnd.svg && hnd.w === 18 && hnd.topOk && hnd.botOk, hnd);
    await app.eval(`window.__yiyue.copySel()`);
    await sleep(250);
    const clip = await app.eval(`window.YiyueNative.readClip()`);
    check('选字：复制到系统剪贴板', clip === selInfo.text, { clip: String(clip).slice(0, 30) });
    const esc = JSON.parse(await app.eval(`(()=>{ window.__yiyue.escalate(); return JSON.stringify({ text:window.__yiyue.SEL.text }); })()`));
    check('选字：再次扩选范围变大', esc.text.length > selInfo.len, { before: selInfo.len, after: esc.text.length });
    await app.eval(`window.__yiyue.clearSel()`);
    check('选字：清除选区', (await app.eval(`window.__yiyue.SEL.text || ''`)) === '');

    const fs0 = await app.eval(`window.__yiyue.state.fontSize`);
    await app.eval(`window.__yiyue.handleAppCommand('font-up')`);
    const fs1 = await app.eval(`window.__yiyue.state.fontSize`);
    await app.eval(`window.__yiyue.handleAppCommand('font-down')`);
    const fs2 = await app.eval(`window.__yiyue.state.fontSize`);
    check('快捷键：字号 +1 / -1', fs1 === fs0 + 1 && fs2 === fs0, { fs0, fs1, fs2 });
    const fs3 = await app.eval(`(()=>{ const y=window.__yiyue; y.handleAppCommand('font-up'); y.handleAppCommand('font-reset'); return y.state.fontSize; })()`);
    check('快捷键：字号重置为 18', fs3 === 18);
    const th0 = await app.eval(`window.__yiyue.state.theme`);
    await app.eval(`window.__yiyue.handleAppCommand('toggle-theme')`);
    const th1 = await app.eval(`window.__yiyue.state.theme`);
    await app.eval(`window.__yiyue.handleAppCommand('toggle-theme')`);
    const th2 = await app.eval(`window.__yiyue.state.theme`);
    check('快捷键：切换主题并切回', th1 !== th0 && th2 === th0, { th0, th1, th2 });
    await app.eval(`window.__yiyue.handleAppCommand('search')`);
    await app.waitFor(`!!document.querySelector('#srInput')`, 2500);
    check('快捷键：Ctrl+F 唤起搜索面板', await app.eval(`document.querySelector('#sheet').classList.contains('on') && !!document.querySelector('#srInput')`));
    await app.eval(`window.__yiyue.closeSheet()`);
    await sleep(150);
    await app.eval(`window.__yiyue.handleAppCommand('copy')`);
    await sleep(150);
    check('快捷键：无选区时复制给出提示', (await app.eval(`document.querySelector('#toast').textContent`)).indexOf('先') >= 0);

    /* ================= 5. 导出 TXT ================= */
    await app.eval(`window.__yiyue.exportSheet()`);
    const outTxt = path.join(dlDir, '亿阅', 'sample.txt');
    const got = await waitFile(outTxt, 6000);
    check('导出 TXT：文件写入 下载目录/亿阅/sample.txt', got, outTxt);
    if (got) {
      const s = fs.readFileSync(outTxt, 'utf8');
      check('导出 TXT：内容含书名、两章正文与全角缩进', s.indexOf('sample') >= 0 && s.indexOf('山雨欲来风满楼') >= 0 && s.indexOf('长街灯火通明') >= 0 && s.indexOf('　　') >= 0, s.slice(0, 80));
    }
    check('导出 TXT：提示保存路径', (await app.eval(`document.querySelector('#toast').textContent`)).indexOf('已保存到') >= 0);

    /* ================= 5.5 背景图透明度 ================= */
    const bgSet = JSON.parse(await app.eval(`(async()=>{ const y=window.__yiyue; const c=document.createElement('canvas'); c.width=64; c.height=90; const g=c.getContext('2d'); g.fillStyle='#3a7bd5'; g.fillRect(0,0,64,90); const blob=await new Promise(r=>c.toBlob(r,'image/png')); const f=new File([blob],'bg.png',{type:'image/png'}); const ok=await y.setBgFromFile(f); return JSON.stringify({ok, has:document.querySelector('#reader').classList.contains('has-bg'), len:y.state.bgImage.length}); })()`));
    check('背景图：可设置自定义阅读背景', bgSet.ok === true && bgSet.has && bgSet.len > 100, bgSet);
    await app.eval(`window.__yiyue.renderSettings()`);
    await app.waitFor(`!!document.querySelector('#bgAlphaR') && !!document.querySelector('#scrimR')`, 3000);
    await app.eval(`(()=>{ const r=document.querySelector('#bgAlphaR'); r.value='35'; r.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await sleep(180);
    const alphaInfo = JSON.parse(await app.eval(`JSON.stringify({ a: window.__yiyue.state.bgAlpha, op: getComputedStyle(document.querySelector('#reader'),'::before').opacity, lv: document.querySelector('#bgAlphaV').textContent, saved: JSON.parse(localStorage.getItem('yiyue.settings')||'{}').bgAlpha })`));
    check('背景图：透明度滑杆可调并即时生效（含持久化）', alphaInfo.a === 0.35 && alphaInfo.op === '0.35' && alphaInfo.lv === '35%' && Math.abs(alphaInfo.saved - 0.35) < 1e-6, alphaInfo);
    await app.eval(`window.__yiyue.closeSheet()`);
    await sleep(150);
    await app.eval(`(()=>{ const y=window.__yiyue; y.state.bgImage=''; y.state.bgAlpha=1; y.saveBg(); y.saveSettings(); y.applySettings(); })()`);

    /* ================= 5.6 书架分类 ================= */
    await app.eval(`window.__yiyue.backToShelf()`);
    await app.waitFor(`!!document.querySelector('#catBar .cat-chip')`, 3000);
    const chips0 = JSON.parse(await app.eval(`JSON.stringify({ chips:[...document.querySelectorAll('#catBar .cat-chip')].map(x=>x.textContent), titles:document.querySelectorAll('.cover .cd-title').length, prog:document.querySelectorAll('.cover .cprog').length, texture:getComputedStyle(document.querySelector('.cover'),'::before').backgroundImage.indexOf('repeating') >= 0 || document.querySelector('.cover').style.backgroundImage.indexOf('repeating') >= 0 })`));
    console.log('cat chips:', chips0.chips.join(' | '));
    check('书架分类：自动按类型分类并显示数量徽标', chips0.chips.some(t => /^全部\s*12$/.test(t)) && chips0.chips.some(t => /^TXT\s*6$/.test(t)) && chips0.chips.some(t => /^Markdown\s*2$/.test(t)) && chips0.chips.some(t => /^Word\s*1$/.test(t)) && chips0.chips.some(t => /^EPUB\s*1$/.test(t)) && chips0.chips.some(t => /^其他\s*2$/.test(t)) && chips0.chips.some(t => /＋ 分类/.test(t)), chips0.chips);
    check('书架卡片新样式：竖排烫金标题 / 进度条，无任何纹理线条', chips0.titles === 12 && chips0.prog === 12 && chips0.texture === false, chips0);
    const deco0 = JSON.parse(await app.eval(`JSON.stringify({frames:document.querySelectorAll('.cover .cd-frame').length, titles:document.querySelectorAll('.cover .cd-title').length, seals:document.querySelectorAll('.cover .cd-seal').length, brands:document.querySelectorAll('.cover .cd-brand').length, fmts:document.querySelectorAll('.cover .cd-fmt').length, seal:document.querySelector('.cover .cd-seal').textContent, title:document.querySelector('.cover .cd-title').textContent, oldCt:document.querySelectorAll('.cover .ct').length, oldSlide:document.querySelectorAll('.cover .cd-vt').length, oldWm:document.querySelectorAll('.cover .wm').length, hasImg:document.querySelectorAll('.cover.has-img').length, bg:document.querySelector('.cover').style.backgroundImage.indexOf('linear-gradient') >= 0})`));
    check('通用书封：鎏金典藏新版（单线金框 / 竖排烫金书名 / 朱砂「亿」印 / 分类与格式底部），无旧版元素', deco0.frames === 12 && deco0.titles === 12 && deco0.seals === 12 && deco0.brands === 12 && deco0.fmts === 12 && deco0.seal === '亿' && deco0.title.length > 0 && deco0.oldCt === 0 && deco0.oldSlide === 0 && deco0.oldWm === 0 && deco0.hasImg === 0 && deco0.bg, deco0);
    await app.eval(`document.querySelector('.cat-chip[data-cf="t:txt"]').click()`);
    await sleep(350);
    const filtered = JSON.parse(await app.eval(`JSON.stringify({ n:document.querySelectorAll('.book').length, fmt:[...document.querySelectorAll('.book .cd-fmt')].map(x=>x.textContent) })`));
    check('书架分类：点 TXT 只看 TXT 类书（含 CSV/JSON/LOG 纯文本）', filtered.n === 6 && filtered.fmt.every(f => ['TXT', 'CSV', 'JSON', 'LOG'].includes(f)) && filtered.fmt.includes('TXT'), filtered);
    await app.eval(`document.querySelector('.cat-chip[data-cf="all"]').click()`);
    await sleep(300);
    await app.screenshot(path.join(SHOTS, 'e2e-shelf-classified.png'));

    // 通过「＋ 分类」新建自定义分类
    await app.eval(`document.querySelector('#catManage').click()`);
    await app.waitFor(`!!document.querySelector('#catMgrNew')`, 2500);
    await app.eval(`(()=>{ const i=document.querySelector('#catMgrNew'); i.value='武侠'; document.querySelector('#catMgrAdd').click(); })()`);
    await app.waitFor(`window.__yiyue.state.cats.includes('武侠')`, 2500);
    await sleep(250);
    check('自定义分类：可在管理面板新建并持久化', await app.eval(`localStorage.getItem('yiyue.cats').indexOf('武侠') >= 0 && !!document.querySelector('#catBar .cat-chip[data-cf="c:武侠"]')`));
    await app.eval(`window.__yiyue.closeSheet()`);
    await sleep(150);

    // 给 sample.txt 指定分类（单本面板）
    await app.eval(`window.__yiyue.bookCatSheet([${J(bTxt.id)}])`);
    await app.waitFor(`document.querySelectorAll('#sheetBody .cat-opt').length === 1`, 2500);
    await app.eval(`document.querySelector('#sheetBody .cat-opt').click()`);
    await app.waitFor(`window.__yiyue.state.all.find(x => x.id === ${J(bTxt.id)}).cats && window.__yiyue.state.all.find(x => x.id === ${J(bTxt.id)}).cats.includes('武侠')`, 4000);
    check('自定义分类：点击即可给书归类并写入数据库', await app.eval(`(async()=>{ const y=window.__yiyue; const all=await y.dbAll(); const b=all.find(x=>x.id===${J(bTxt.id)}); return Array.isArray(b.cats) && b.cats.includes('武侠'); })()`));
    await app.eval(`window.__yiyue.closeSheet()`);
    await sleep(350);
    check('自定义分类：书架出现分类标签与计数', await app.eval(`(()=>{ const chip=document.querySelector('#catBar .cat-chip[data-cf="c:武侠"]'); const book=document.querySelector('.book[data-id="${bTxt.id}"]'); return !!chip && /1/.test(chip.textContent) && !!book && !!book.querySelector('.cd-brand') && book.querySelector('.cd-brand').textContent === '武侠'; })()`));
    await app.eval(`document.querySelector('.cat-chip[data-cf="c:武侠"]').click()`);
    await sleep(300);
    check('自定义分类：按分类筛选只显示归类过的书', await app.eval(`document.querySelectorAll('.book').length === 1 && document.querySelector('.book').dataset.id === ${J(bTxt.id)}`));
    await sleep(200);

    // 批量分类：两本书同时归入「工作资料」
    await app.eval(`window.__yiyue.bookCatSheet([${J(bTxt.id)}, ${J(bMd.id)}])`);
    await app.waitFor(`!!document.querySelector('#catNew')`, 2500);
    await app.eval(`(()=>{ const i=document.querySelector('#catNew'); i.value='工作资料'; document.querySelector('#catNewBtn').click(); })()`);
    await app.waitFor(`window.__yiyue.state.cats.includes('工作资料')`, 3000);
    await sleep(350);
    check('自定义分类：面板内新建并批量归类多本书', await app.eval(`(async()=>{ const y=window.__yiyue; const all=await y.dbAll(); const a=all.find(x=>x.id===${J(bTxt.id)}); const b=all.find(x=>x.id===${J(bMd.id)}); return a.cats.includes('工作资料') && b.cats.includes('工作资料') && a.cats.includes('武侠'); })()`));
    await app.eval(`window.__yiyue.closeSheet()`);
    await sleep(200);
    await app.eval(`document.querySelector('.cat-chip[data-cf="all"]').click()`);
    await sleep(300);

    // 重命名 & 删除分类
    await app.eval(`document.querySelector('#catManage').click()`);
    await app.waitFor(`document.querySelectorAll('#sheetBody [data-ren]').length === 2`, 2500);
    check('界面精简：分类管理面板不再显示说明与空态提示', await app.eval(`document.querySelector('#sheetBody').textContent.indexOf('按格式的自动分类') < 0 && document.querySelector('#sheetBody').textContent.indexOf('还没有自定义分类') < 0 && !document.querySelector('#sheetBody .cat-tip')`));
    await app.eval(`document.querySelector('#sheetBody [data-ren="0"]').click()`);
    await app.waitFor(`document.querySelector('#modal').classList.contains('on') && !!document.querySelector('#modalBody .modal-input')`, 2500);
    await app.eval(`(()=>{ const i=document.querySelector('#modalBody .modal-input'); i.value='玄幻'; document.querySelector('#modalFoot button.primary').click(); })()`);
    await app.waitFor(`window.__yiyue.state.cats.includes('玄幻')`, 4000);
    await sleep(600);
    check('自定义分类：重命名后同步更新书籍与持久化', await app.eval(`(async()=>{ const y=window.__yiyue; const all=await y.dbAll(); const b=all.find(x=>x.id===${J(bTxt.id)}); return !y.state.cats.includes('武侠') && y.state.cats.includes('玄幻') && b.cats.includes('玄幻') && !b.cats.includes('武侠') && localStorage.getItem('yiyue.cats').indexOf('玄幻') >= 0; })()`));
    await app.waitFor(`document.querySelectorAll('#sheetBody [data-del]').length === 2`, 3000);
    await app.eval(`document.querySelector('#sheetBody [data-del="0"]').click()`);
    await app.waitFor(`document.querySelector('#modal').classList.contains('on')`, 2500);
    await app.eval(`document.querySelector('#modalFoot button.danger').click()`);
    await app.waitFor(`!window.__yiyue.state.cats.includes('玄幻')`, 4000);
    await sleep(600);
    check('自定义分类：删除分类只取消归类、不删书', await app.eval(`(async()=>{ const y=window.__yiyue; const all=await y.dbAll(); const b=all.find(x=>x.id===${J(bTxt.id)}); return !y.state.cats.includes('玄幻') && all.some(x=>x.id===${J(bTxt.id)}) && !(b.cats||[]).includes('玄幻') && (b.cats||[]).includes('工作资料'); })()`));
    await app.eval(`window.__yiyue.closeSheet(); window.__yiyue.state.catFilter = 'all'; window.__yiyue.renderShelf();`);
    await sleep(350);
    // 管理栏的分类按钮
    await app.eval(`document.querySelector('#btnBatch').click()`);
    await app.waitFor(`document.querySelector('#batchbar').classList.contains('on') && !!document.querySelector('#bCat')`, 2500);
    check('批量管理：工具栏含「分类」按钮', await app.eval(`document.querySelector('#bCat').textContent === '分类'`));
    await app.eval(`document.querySelector('#bCat').click()`);
    await sleep(250);
    check('批量管理：未选书时点分类给出提示', await app.eval(`document.querySelector('#toast').textContent.indexOf('先选几本') >= 0`));
    await app.eval(`document.querySelector('#btnBatch').click()`);
    await sleep(300);

    /* ================= 5.7 书架设置（书架专用面板） / 目录左半屏 ================= */
    check('书架设置：顶栏提供设置入口', await app.eval(`!!document.querySelector('#btnShelfSettings') && !document.querySelector('#btnShelfSettings').hidden`));
    await app.eval(`document.querySelector('#btnShelfSettings').click()`);
    await app.waitFor(`document.querySelector('#sheet').classList.contains('on') && !!document.querySelector('#segTheme')`, 3000);
    const shelfSet = JSON.parse(await app.eval(`JSON.stringify({ title:document.querySelector('#sheetTitle').textContent, cols:!!document.querySelector('#segShelfCols'), sort:!!document.querySelector('#segShelfSort'), prog:!!document.querySelector('#segShelfProg'), readerOnly:!!document.querySelector('#fsV')||!!document.querySelector('#lhR')||!!document.querySelector('#padR')||!!document.querySelector('#segFont')||!!document.querySelector('#segScript')||!!document.querySelector('#bgPick'), pos:!!document.querySelector('#posV'), tocLeft:document.querySelector('#sheet').classList.contains('toc-left') })`));
    check('书架设置：使用书架专用面板（主题 / 每行册数 / 排序 / 进度显示），不含阅读排版项', shelfSet.title === '书架设置' && shelfSet.cols && shelfSet.sort && shelfSet.prog && !shelfSet.readerOnly && !shelfSet.pos && !shelfSet.tocLeft, shelfSet);
    // 排序切换：书名
    await app.eval(`document.querySelector('#segShelfSort button[data-ss="title"]').click()`);
    await sleep(320);
    const sortInfo = JSON.parse(await app.eval(`(()=>{ const y=window.__yiyue; const arr=y.state.books.map(b=>b.title); const sorted=arr.slice().sort((a,b)=>a.localeCompare(b,'zh-Hans-CN-u-co-pinyin',{numeric:true})); const saved=JSON.parse(localStorage.getItem('yiyue.settings')||'{}'); const firstDom=document.querySelector('.book .bt'); return JSON.stringify({ ok: arr.join('|')===sorted.join('|'), mode:y.state.shelfSort, saved:saved.shelfSort, firstDom:firstDom?firstDom.textContent:'' }); })()`));
    check('书架设置：排序切换为书名并持久化', sortInfo.ok && sortInfo.mode === 'title' && sortInfo.saved === 'title' && sortInfo.firstDom === sortInfo.firstDom, sortInfo);
    await app.eval(`document.querySelector('#segShelfSort button[data-ss="recent"]').click()`);
    await sleep(260);
    // 每行册数：6 列
    await app.eval(`document.querySelector('#segShelfCols button[data-sc="6"]').click()`);
    await sleep(320);
    const colsInfo = JSON.parse(await app.eval(`(()=>{ const g=document.querySelector('#grid'); const saved=JSON.parse(localStorage.getItem('yiyue.settings')||'{}'); const cols=getComputedStyle(g).gridTemplateColumns.split(' ').length; return JSON.stringify({ attr:document.querySelector('#shelf').getAttribute('data-cols'), saved:saved.shelfCols, cols }); })()`));
    check('书架设置：每行册数可改为 6 列并生效持久化', colsInfo.attr === '6' && colsInfo.saved === '6' && colsInfo.cols === 6, colsInfo);
    await app.eval(`document.querySelector('#segShelfCols button[data-sc="auto"]').click()`);
    await sleep(260);
    // 进度显示：隐藏
    await app.eval(`document.querySelector('#segShelfProg button[data-sp="0"]').click()`);
    await sleep(260);
    const progInfo = JSON.parse(await app.eval(`(()=>{ const sh=document.querySelector('#shelf'); const saved=JSON.parse(localStorage.getItem('yiyue.settings')||'{}'); const bar=document.querySelector('.book .cover .cprog'); return JSON.stringify({ noProg:sh.classList.contains('no-progress'), saved:saved.showProgress, hidden:getComputedStyle(bar).display === 'none' }); })()`));
    check('书架设置：可隐藏进度（封面进度条与底部进度条/百分比）并持久化', progInfo.noProg && progInfo.saved === false && progInfo.hidden, progInfo);
    await app.eval(`document.querySelector('#segShelfProg button[data-sp="1"]').click()`);
    await sleep(220);
    // 主题：深色再切回
    await app.eval(`document.querySelector('#segTheme button[data-t="dark"]').click()`);
    await sleep(200);
    const themeInfo = JSON.parse(await app.eval(`(()=>{ const saved=JSON.parse(localStorage.getItem('yiyue.settings')||'{}'); return JSON.stringify({ attr:document.documentElement.getAttribute('data-theme'), saved:saved.theme }); })()`));
    check('书架设置：主题即时切换并持久化', themeInfo.attr === 'dark' && themeInfo.saved === 'dark', themeInfo);
    await app.eval(`document.querySelector('#segTheme button[data-t="light"]').click()`);
    await sleep(180);
    await app.eval(`window.__yiyue.closeSheet()`);
    await sleep(220);

    // 目录：左半屏侧栏
    await app.eval(`(async()=>{ const y=window.__yiyue; await y.openBook(${J(bTxt.id)}); })()`);
    await sleep(280);
    await app.eval(`window.__yiyue.renderToc()`);
    await app.waitFor(`document.querySelector('#sheet').classList.contains('on') && document.querySelector('#sheet').classList.contains('toc-left') && document.querySelectorAll('#sheetBody .toc-item').length >= 2`, 3000);
    await sleep(380);
    const tocGeom = JSON.parse(await app.eval(`(()=>{ const r=document.querySelector('#sheet').getBoundingClientRect(); return JSON.stringify({ left:Math.round(r.left), top:Math.round(r.top), width:Math.round(r.width), height:Math.round(r.height), vw:innerWidth, vh:innerHeight, cls:document.querySelector('#sheet').className, items:document.querySelectorAll('#sheetBody .toc-item').length }); })()`));
    check('阅读目录：以左半屏侧栏出现（贴左、半宽、满高）', tocGeom.left === 0 && tocGeom.top === 0 && tocGeom.width >= tocGeom.vw * 0.45 && tocGeom.width <= tocGeom.vw * 0.55 && Math.abs(tocGeom.height - tocGeom.vh) <= 2 && tocGeom.items === 2, tocGeom);
    await app.screenshot(path.join(SHOTS, 'e2e-toc-left.png'));
    await app.eval(`document.querySelectorAll('#sheetBody .toc-item')[1].click()`);
    await sleep(420);
    check('阅读目录：点选章节后关闭侧栏', await app.eval(`!document.querySelector('#sheet').classList.contains('on')`));
    await app.eval(`window.__yiyue.backToShelf()`);
    await sleep(280);

    // 不再抓取/展示网站原封面：即使旧数据里残留 cover 字段，书架仍展示新版通用封面
    await app.eval(`(async()=>{ const y=window.__yiyue; const b=(await y.dbAll()).find(x=>x.id===${J(bTxt.id)}); b.cover='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='; await y.dbPut(b); await y.renderShelf(); })()`);
    await sleep(350);
    const covCard = JSON.parse(await app.eval(`(()=>{ const el=document.querySelector('.book[data-id="${bTxt.id}"]'); const cov=el && el.querySelector('.cover'); return JSON.stringify({ has: !!(cov && cov.classList.contains('has-img')), imgBg: cov ? cov.style.backgroundImage.indexOf('data:image') >= 0 : false, frame: !!(cov && cov.querySelector('.cd-frame')), title: !!(cov && cov.querySelector('.cd-title')), seal: !!(cov && cov.querySelector('.cd-seal')), prog: !!(cov && cov.querySelector('.cprog')), card: cov ? cov.getBoundingClientRect().width : 0 }); })()`));
    check('书籍封面：不再使用抓取的网站原封面，统一展示鎏金典藏通用封面', !covCard.has && !covCard.imgBg && covCard.frame && covCard.title && covCard.seal && covCard.prog && covCard.card > 40, covCard);
    check('原封面抓取接口已移除', await app.eval(`!window.__yiyue.coverCandidatesFromDoc && !window.__yiyue.ensureBookCover && !window.YiyueNative.fetchImage`));
    await app.eval(`(async()=>{ const y=window.__yiyue; const b=(await y.dbAll()).find(x=>x.id===${J(bTxt.id)}); delete b.cover; await y.dbPut(b); await y.renderShelf(); })()`);
    await sleep(280);
    await app.screenshot(path.join(SHOTS, 'e2e-shelf-new-covers.png'));

    /* ================= 6. 无痕阅读 ================= */
    await app.eval(`window.__yiyue.backToShelf()`);
    await sleep(250);
    await app.eval(`window.__yiyue.setIncognito(true)`);
    await sleep(150);
    await importText(app, '无痕测试.txt', '第一章 无痕\n无人知晓的秘密。\n');
    const inc = JSON.parse(await app.eval(`(async()=>{ const y=window.__yiyue; const all=await y.dbAll(); const t=y.state.temp.find(b=>b.title==='无痕测试'); return JSON.stringify({ temp: y.state.temp.length, inDb: all.some(b=>b.title==='无痕测试'), id: t && t.id }); })()`));
    check('无痕阅读：导入的书只在内存、不落盘', inc.temp === 1 && inc.inDb === false && !!inc.id, inc);
    await app.eval(`(async()=>{ await window.__yiyue.openBook(${J(inc.id)}); })()`);
    await sleep(250);
    check('无痕阅读：可正常打开阅读', await app.eval(`document.querySelector('#content').textContent.indexOf('无人知晓的秘密') >= 0`));
    await app.eval(`window.__yiyue.backToShelf(); window.__yiyue.setIncognito(false);`);
    await sleep(250);
    const inc2 = JSON.parse(await app.eval(`(async()=>{ const y=window.__yiyue; const all=await y.dbAll(); return JSON.stringify({ temp:y.state.temp.length, incog:y.state.incognito, inDb:all.some(b=>b.title==='无痕测试') }); })()`));
    check('无痕阅读：退出后临时书被清理且未写入数据库', inc2.temp === 0 && inc2.incog === false && inc2.inDb === false, inc2);

    /* ================= 7. 私密空间（6 位数字密码） ================= */
    await app.eval(`window.__yiyue.saveVaultPw('246810')`);
    check('私密空间：保存 6 位数字密码并标记为新版', await app.eval(`window.__yiyue.vaultPwModern() === true && localStorage.getItem('yiyue.vault.ver') === '2'`));
    await app.eval(`window.__yiyue.enterVault()`);
    await sleep(200);
    check('私密空间：进入后状态切换', await app.eval(`window.__yiyue.state.vault === true`));
    await importText(app, '秘密文件.txt', '第一章 秘密\n这是私密空间里的内容。\n');
    const vaultDb = JSON.parse(await app.eval(`(async()=>{ const y=window.__yiyue; const all=await y.dbAll(); const b=all.find(x=>x.title==='秘密文件'); return JSON.stringify({ vault: !!(b && b.vault), inShelf: y.state.books.some(x=>x.title==='秘密文件'), inAll: y.state.all.some(x=>x.title==='秘密文件') }); })()`));
    check('私密空间：导入的书带 vault 标记且不混入普通书架', vaultDb.vault && vaultDb.inShelf === false && vaultDb.inAll === true, vaultDb);
    await app.eval(`window.__yiyue.exitVault()`);
    await app.waitFor(`window.__yiyue.state.vault === false && !window.__yiyue.state.books.some(b=>b.title==='秘密文件')`, 3000);
    check('私密空间：退出后普通书架看不到私密书', true);
    await app.eval(`window.__yiyue.vaultGate()`);
    await app.waitFor(`document.querySelector('#modal').classList.contains('on') && !!document.querySelector('#modalBody .modal-input.pin')`, 2500);
    const pinMeta = JSON.parse(await app.eval(`(()=>{ const i=document.querySelector('#modalBody .modal-input.pin'); return JSON.stringify({ max:i.maxLength, mode:i.getAttribute('inputmode'), title:document.querySelector('#modalTitle').textContent }); })()`));
    check('私密空间：密码框为 6 位居中 PIN 输入框', pinMeta.max === 6 && pinMeta.mode === 'numeric', pinMeta);
    await app.eval(`(()=>{ const i=document.querySelector('#modalBody .modal-input.pin'); i.value='000000'; i.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#modalFoot button.primary').click(); })()`);
    await sleep(500);
    check('私密空间：错误密码被拒绝并提示', await app.eval(`window.__yiyue.state.vault === false && document.querySelector('#modal').classList.contains('on') && (document.querySelector('#pwErr').textContent || '').length > 0`), await app.eval(`document.querySelector('#pwErr').textContent`));
    await app.eval(`(()=>{ const i=document.querySelector('#modalBody .modal-input.pin'); i.value='2468a1b0x'; i.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#modalFoot button.primary').click(); })()`);
    await app.waitFor(`window.__yiyue.state.vault === true && !document.querySelector('#modal').classList.contains('on')`, 4000);
    check('私密空间：输入过滤非数字后正确密码可进入', await app.eval(`window.__yiyue.state.vault === true && !window.__yiyue.state.books.some(b=>b.title==='秘密文件') && window.__yiyue.state.all.some(b=>b.title==='秘密文件')`));
    await app.screenshot(path.join(SHOTS, 'e2e-vault.png'));
    await app.eval(`window.__yiyue.exitVault()`);
    await sleep(250);

    /* ================= 8. 网址抓取 ================= */
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const lport = srv.address().port;
    await app.eval(`window.__yiyue.importFromUrl('http://127.0.0.1:${lport}/')`);
    await app.waitFor(`/不允许访问内网地址/.test(document.querySelector('#toast').textContent)`, 5000);
    check('网址抓取：拦截内网 / 回环地址', await app.eval(`/不允许访问内网地址/.test(document.querySelector('#toast').textContent)`));
    srv.close();

    await app.eval(`window.__yiyue.importFromUrl('https://example.com/')`);
    let extOk = false;
    try {
      await app.waitFor(`window.__yiyue.state.all.some(b => /Example Domain/i.test(b.title)) || /抓取失败|超时|失败/.test(document.querySelector('#toast').textContent)`, 30000, 300);
      extOk = await app.eval(`window.__yiyue.state.all.some(b => /Example Domain/i.test(b.title))`);
    } catch (e) { /* 超时按网络不可用处理 */ }
    if (extOk) {
      const ext = JSON.parse(await app.eval(`(()=>{ const b=window.__yiyue.state.all.find(x=>/Example Domain/i.test(x.title)); return JSON.stringify({ title:b.title, chars:b.chars, text:window.__yiyue.state.cur && window.__yiyue.state.cur.title }); })()`));
      check('网址抓取：公网页面抓取成功并生成书籍', ext.chars > 20 && /Example Domain/i.test(ext.title), ext);
    } else {
      warn('公网抓取（example.com）在当前网络环境不可达，已跳过该断言；内网拦截断言仍有效');
    }
    await app.eval(`window.__yiyue.backToShelf()`);
    await sleep(200);

    /* ================= 9. 听书：定时关闭 / 连播开关 ================= */
    const ttsLong = [
      '第一章 长夜',
      '第一段的第一句话，用来让朗读持续一段时间。第二句话稍长一点，保证定时器触发时还在朗读。',
      '第二段的开头在这里。这一句也不能太短，否则整章很快就会读完。',
      '第三段继续补充内容。再读一句，让队列保持充足。',
      '第四段也要写长一点。这样定时暂停时一定还停在第一章。',
      '第五段依然是正文。多一句话就多一分稳妥。',
      '第六段收尾一下。最后再来一句完整的话。'
    ].join('\n');
    const ttsShort = '第一章 甲\n短句一。\n第二章 乙\n短句二。\n';
    await importText(app, '听书定时测试.txt', ttsLong);
    await importText(app, '听书控制测试.txt', ttsShort);
    const ttsLongId = await app.eval(`window.__yiyue.state.all.find(b=>b.title==='听书定时测试').id`);
    const ttsId = await app.eval(`window.__yiyue.state.all.find(b=>b.title==='听书控制测试').id`);
    await app.eval(`(async()=>{ const y=window.__yiyue; await y.openBook(${J(ttsLongId)}); y.setUI(true); })()`);
    await sleep(300);
    await app.eval(`window.__yiyue.ttsSetRate(2.0, false)`);

    // 打开朗读选位面板 → 切到本地离线语音，避免依赖外网
    await app.eval(`document.querySelector('[data-act="tts"]').click()`);
    await app.waitFor(`document.querySelector('#sheet').classList.contains('on') && !!document.querySelector('#ttsPickList')`, 5000);
    check('听书：点「朗读」先弹出全文选位界面', await app.eval(`!window.__yiyue.TTS.on && document.querySelectorAll('#ttsPickList .tts-pk-item').length === 7 && document.querySelector('#ttsPickList .tts-pk-item .tts-pk-tx').textContent === '第一章 长夜'`), await app.eval(`document.querySelectorAll('#ttsPickList .tts-pk-item').length`));
    check('界面精简：听书选位面板不再显示说明提示', await app.eval(`!document.querySelector('#sheetBody .tts-pk-tip')`));
    check('听书：章节标题被收集为可朗读段落（排在章首）', await app.eval(`(()=>{ const p=window.__yiyue.ttsCollect(); return p[0].head === true && p[0].text === '第一章 长夜' && p[0].ch === 0 && p[1].text.indexOf('第一段的第一句话') === 0 && p[1].head === false; })()`));
    await app.eval(`window.__yiyue.closeSheet(); window.__yiyue.ttsVoiceSheet();`);
    await app.waitFor(`!!document.querySelector('#ttsTabs')`, 4000);
    await app.eval(`document.querySelector('#ttsTabs button[data-e="sapi"]').click()`);
    await app.waitFor(`document.querySelector('#sheet').classList.contains('on') && document.querySelectorAll('#ttsVList .tts-v').length > 0`, 12000);
    check('界面精简：音色面板不再显示引擎说明提示', await app.eval(`!document.querySelector('#sheetBody .tts-note') && document.querySelector('#sheetBody').textContent.indexOf('System.Speech') < 0 && document.querySelector('#sheetBody').textContent.indexOf('微软 Edge 朗读服务') < 0`));
    await sleep(250);
    await app.eval(`window.__yiyue.closeSheet()`);
    await sleep(150);

    // 9.1 按时间暂停
    await app.eval(`window.__yiyue.ttsSetSleep('time', 30)`);
    check('听书：设置 30 分钟定时', await app.eval(`window.__yiyue.TTS.sleepMode === 'time' && window.__yiyue.TTS.sleepSetMin === 30`));
    await app.eval(`window.__yiyue.ttsStart(0, 0)`);
    await app.waitFor(`(()=>{ const a=window.__yiyue.TTSAudio; return window.__yiyue.TTS.on && a.curId && !a.el.paused; })()`, 15000);
    check('听书：开始朗读并出声（本地离线语音，从章标题起读）', await app.eval(`window.__yiyue.TTS.on === true && window.__yiyue.TTS.chIdx === 0 && window.__yiyue.TTS.paras[window.__yiyue.TTS.cur].head === true`), await app.eval(`JSON.stringify({cur:window.__yiyue.TTS.cur, text:window.__yiyue.TTS.paras[window.__yiyue.TTS.cur].text})`));
    await app.eval(`window.__yiyue.TTS.sleepAt = Date.now() + 1200`);
    await app.waitFor(`window.__yiyue.TTS.sleepMode === 'off' && window.__yiyue.TTS.paused === true`, 6000);
    check('听书：定时到点自动暂停', await app.eval(`window.__yiyue.TTS.paused === true && window.__yiyue.TTSAudio.el.paused === true && window.__yiyue.TTS.on === true && /定时结束/.test(document.querySelector('#toast').textContent)`));
    await app.eval(`window.__yiyue.ttsStop(true)`);
    await sleep(250);

    // 9.2 关闭自动连播：读完本章自动停（换短书，读完第一章很快）
    await app.eval(`(async()=>{ const y=window.__yiyue; await y.openBook(${J(ttsId)}); y.setUI(true); })()`);
    await sleep(250);
    await app.eval(`window.__yiyue.ttsSetRate(2.5, false); window.__yiyue.TTS.continuous = false;`);
    await app.eval(`window.__yiyue.ttsStart(0, 0)`);
    await app.waitFor(`window.__yiyue.TTS.on === true`, 8000);
    await app.waitFor(`/自动连播已关闭/.test(document.querySelector('#toast').textContent) && window.__yiyue.TTS.on === false`, 20000);
    check('听书：关闭自动连播后读完本章自动停止', await app.eval(`/自动连播已关闭/.test(document.querySelector('#toast').textContent) && window.__yiyue.TTS.on === false && window.__yiyue.TTS.chIdx === 0`));
    await app.eval(`window.__yiyue.TTS.continuous = true`);

    // 9.3 本章结束定时
    await app.eval(`window.__yiyue.ttsSetSleep('chapter')`);
    await app.eval(`window.__yiyue.ttsStart(0, 0)`);
    await app.waitFor(`window.__yiyue.TTS.on === true`, 8000);
    await app.waitFor(`/定时关闭已生效/.test(document.querySelector('#toast').textContent) && window.__yiyue.TTS.on === false`, 20000);
    check('听书：「本章结束」定时在读完后停止', await app.eval(`/定时关闭已生效/.test(document.querySelector('#toast').textContent) && window.__yiyue.TTS.on === false && window.__yiyue.TTS.sleepMode === 'off'`));

    // 9.4 媒体键 / 托盘菜单命令：tts-toggle 在未开念时打开选位面板
    await app.eval(`window.__yiyue.handleAppCommand('tts-toggle')`);
    await app.waitFor(`document.querySelector('#sheet').classList.contains('on') && !!document.querySelector('#ttsPickList')`, 4000);
    check('菜单 / 快捷键：tts-toggle 打开选位面板', await app.eval(`!window.__yiyue.TTS.on`));
    await app.eval(`window.__yiyue.closeSheet()`);
    await sleep(150);

    // 9.4b 音频播放失败（AUDIO_RENDERER_ERROR）：偶发一次自动重试；持续失败明确提示检查音频输出设备
    await app.eval(`window.__origPlay = HTMLMediaElement.prototype.play; window.__playCalls = 0; HTMLMediaElement.prototype.play = function(){ window.__playCalls++; if (window.__playCalls === 1) return Promise.reject(Object.assign(new Error('PipelineStatus::AUDIO_RENDERER_ERROR: audio render error'), { name: 'NotSupportedError' })); return window.__origPlay.apply(this, arguments); };`);
    await app.eval(`window.__yiyue.ttsSetRate(2.0, false); window.__yiyue.ttsStart(0, 0)`);
    await app.waitFor(`window.__yiyue.TTS.on === true && window.__playCalls >= 2 && (()=>{ const a=window.__yiyue.TTSAudio; return a.curId && !a.el.paused; })()`, 15000);
    await sleep(300);
    check('听书：音频管线偶发报错时自动换播放器重试并继续朗读', await app.eval(`window.__yiyue.TTS.on === true && window.__playCalls >= 2 && !/合成失败/.test(document.querySelector('#toast').textContent || '')`), await app.eval(`JSON.stringify({on:window.__yiyue.TTS.on, calls:window.__playCalls, toast:document.querySelector('#toast').textContent})`));
    await app.eval(`window.__yiyue.ttsStop(true)`);
    await sleep(250);
    await app.eval(`HTMLMediaElement.prototype.play = function(){ return Promise.reject(Object.assign(new Error('PipelineStatus::AUDIO_RENDERER_ERROR: audio render error'), { name: 'NotSupportedError' })); };`);
    await app.eval(`window.__yiyue.ttsStart(0, 0)`);
    await app.waitFor(`window.__yiyue.TTS.on === false && /无法播放语音/.test(document.querySelector('#toast').textContent)`, 8000);
    check('听书：持续无法播放时提示检查音频输出设备，不再误报“合成失败”', await app.eval(`window.__yiyue.TTS.on === false && /无法播放语音/.test(document.querySelector('#toast').textContent) && !/合成失败/.test(document.querySelector('#toast').textContent)`), await app.eval(`document.querySelector('#toast').textContent`));
    await app.eval(`HTMLMediaElement.prototype.play = window.__origPlay; delete window.__origPlay;`);

    // 9.5 使用说明可直接打开
    await app.eval(`window.__yiyue.backToShelf()`);
    await sleep(200);
    await app.eval(`window.__yiyue.handleAppCommand('open-guide')`);
    await app.waitFor(`window.__yiyue.state.cur && /使用说明/.test(window.__yiyue.state.cur.title)`, 6000);
    check('菜单：打开内置使用说明', await app.eval(`!document.querySelector('#reader').classList.contains('hidden') && document.querySelector('#content').textContent.indexOf('听书') >= 0`));
    await app.eval(`window.__yiyue.backToShelf()`);
    await sleep(300);
    await app.screenshot(path.join(SHOTS, 'e2e-shelf.png'));

    const errs1 = app.pageErrors.slice();
    check('运行期页面无未捕获异常 / 控制台报错', errs1.length === 0, errs1.slice(0, 5));

    /* ================= 10. 重启后持久化 ================= */
    await app.close();
    await sleep(500);
    app2 = new App({ userData, env });
    await app2.launch();
    await app2.waitFor(`window.__yiyue.state.all.length >= 12`, 12000);
    const persisted = JSON.parse(await app2.eval(`JSON.stringify({ n: window.__yiyue.state.all.length, titles: window.__yiyue.state.all.map(b=>b.title), vault: window.__yiyue.state.all.filter(b=>b.vault).map(b=>b.title), ver: localStorage.getItem('yiyue.vault.ver') })`));
    check('重启后书架与私密书仍然保留', persisted.n >= 12 && persisted.titles.includes('DOCX 测试书') && persisted.titles.includes('EPUB 测试书') && persisted.vault.includes('秘密文件'), persisted);
    check('重启后私密空间密码版本保留', persisted.ver === '2' && (await app2.eval(`window.__yiyue.vaultPwModern() === true`)));
    await app2.close();
    await sleep(500);

    /* ================= 11. 文件关联参数启动 ================= */
    app3 = new App({ userData: fs.mkdtempSync(path.join(os.tmpdir(), 'yiyue-ud3-')), env, args: [path.join(FX, 'sample.txt')] });
    await app3.launch();
    let assocOk = false;
    try {
      await app3.waitFor(`window.__yiyue.state.all.some(b => b.title === 'sample' && b.format === 'TXT')`, 12000);
      assocOk = true;
    } catch (e) { /* ignore */ }
    const assoc = JSON.parse(await app3.eval(`JSON.stringify({ titles: window.__yiyue.state.all.map(b=>b.title), reader: !document.querySelector('#reader').classList.contains('hidden'), cur: window.__yiyue.state.cur && window.__yiyue.state.cur.title })`));
    check('命令行 / 文件关联传入的 TXT 自动导入', assocOk && assoc.titles.includes('sample'), assoc);
    check('自动导入后直接进入阅读页', assoc.reader === true && assoc.cur === 'sample', assoc);
    await app3.close();
  } catch (e) {
    failed++;
    failures.push('脚本异常：' + e.message);
    console.error('E2E ABORTED:', e);
    if (app) console.error(app.console.join('').slice(-2500));
  } finally {
    try { srv.close(); } catch (e) { /* ignore */ }
    if (app) await app.close().catch(() => {});
    if (app2) await app2.close().catch(() => {});
    if (app3) await app3.close().catch(() => {});
  }

  console.log('\n========== E2E 结果：通过 ' + passed + ' / 失败 ' + failed + ' ==========');
  if (failed) console.log('失败项：\n - ' + failures.join('\n - '));
  process.exit(failed ? 1 : 0);
})();
